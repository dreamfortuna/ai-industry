import { setTimeout as delay } from "node:timers/promises";
import { decode, publicIdentity } from "./catalog.mjs";

const OAI = "https://oaipmh.arxiv.org/oai";
const DAY = 86_400_000;
const SPACING = 3100;
const SETS = {"rss-arxiv-robotics":"cs:cs:RO","rss-arxiv-hci":"cs:cs:HC"};
export const arxivSource = id => Object.hasOwn(SETS,id);
/** arXiv's combined legacy API limit also covers RSS. Serialize RSS and OAI on one queue. */
export function pacedArxivReader(read, state, {pause=delay,clock=Date.now}={}) {
  let tail=Promise.resolve();
  return (url,headers) => {
    const scheduled=tail.then(async()=>{
      const now=clock();
      const postponed=Date.parse(state.retryAfter)-now;
      if(postponed>0) throw Object.assign(new Error("arXiv Retry-After"),{retryAfterMs:postponed});
      const gap=SPACING-(now-Date.parse(state.lastRequestAt));
      if(gap>0) await pause(Math.min(gap,SPACING));
      state.lastRequestAt=new Date(clock()).toISOString();
      try {return await read(url,headers);}
      catch(err) {
        if(err.retryAfterMs>0) state.retryAfter=new Date(clock()+err.retryAfterMs).toISOString();
        throw err;
      }
    });
    tail=scheduled.catch(()=>{});
    return scheduled;
  };
}
const idPattern = /^(?:\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})$/i;
function paperId(url) {
  const id=new URL(publicIdentity(url)).pathname.slice("/abs/".length);
  return idPattern.test(id) ? id : null;
}
function dateFromVersion(text) {
  if (!text || !/\b(?:GMT|UTC)$|Z$/i.test(text.trim())) return null;
  const millis=Date.parse(text);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}

/** arXiv's OAI datestamp includes administrative revisions. Only dated arXivRaw <version> elements establish paper dates. */
export function parseVersions(xml) {
  if (!/<OAI-PMH\b/.test(xml)) throw new Error("arXiv OAI 返回的内容不是元数据");
  const error=xml.match(/<error\b[^>]*\bcode=["']([^"']+)/);
  if (error && error[1]!=="noRecordsMatch") throw new Error("arXiv OAI "+error[1]);
  if (!error && !/<ListRecords\b/.test(xml)) throw new Error("arXiv OAI 缺少批量记录");
  const papers={};
  for (const [,body] of xml.matchAll(/<arXivRaw\b[^>]*>([\s\S]*?)<\/arXivRaw>/g)) {
    const id=body.match(/<id>([^<]+)<\/id>/)?.[1]?.trim();
    if (!id || !idPattern.test(id)) continue;
    const versions=new Map();
    let latestVersion=0;
    for(const [,n,entry] of body.matchAll(/<version\s+version=["']v([1-9]\d*)["'][^>]*>([\s\S]*?)<\/version>/g)) {
      latestVersion=Math.max(latestVersion,Number(n));
      const stamp=dateFromVersion(entry.match(/<date>([^<]*)<\/date>/)?.[1]);
      if (stamp) versions.set(Number(n),stamp);
    }
    const publishedAt=versions.get(1);
    if (!publishedAt) continue;
    const version=latestVersion;
    const updatedAt=versions.get(version);
    if (updatedAt>=publishedAt) papers[id]={publishedAt,updatedAt,version};
  }
  const token=xml.match(/<resumptionToken\b[^>]*>([^<]*)<\/resumptionToken>/)?.[1]?.trim();
  return {papers,next:token ? decode(token) : null};
}

export async function enrichArxivDates(content,state,{now,read,clock=Date.now}) {
  const cache=state.arxivMetadata ??= {groups:{}};
  const needed=new Map();
  for(const item of content.articles) {
    if(!arxivSource(item.sourceId)) continue;
    const day=(item.announcedAt ?? item.publishedAt).slice(0,10);
    const key=day+"|"+SETS[item.sourceId];
    if (!needed.has(key)) needed.set(key,new Set());
    needed.get(key).add(paperId(item.url));
  }
  for (const key of Object.keys(cache.groups)) if (Date.parse(key.slice(0,10))<now-28*DAY) delete cache.groups[key];
  let remaining=8;
  for (const [key,ids] of [...needed].sort(([a],[b])=>b.localeCompare(a))) {
    if (!remaining || Date.parse(cache.retryAfter)>now) break;
    const [day,set]=key.split("|");
    const group=cache.groups[key] ??= {papers:{}};
    if ([...ids].every(id=>Object.hasOwn(group.papers,id))) continue;
    if (Date.parse(group.checkAfter)>now) continue;
    // A bounded number of sequential requests. A resumption token resumes an unfinished page at the next tick.
    do {
      remaining--;
      const params=group.next ? {verb:"ListRecords",resumptionToken:group.next}
        : {verb:"ListRecords",metadataPrefix:"arXivRaw",from:day,until:day,set};
      try {
        const response=await read(OAI+"?"+new URLSearchParams(params));
        const page=parseVersions(response.text);
        Object.assign(group.papers,page.papers);
        group.next=page.next;
        if (!group.next) group.checkAfter=new Date(now+6*3600000).toISOString();
      } catch(err) {
        if (String(err.message).includes("badResumptionToken")) group.next=null;
        const backoff=Math.max(Number(err.retryAfterMs)||0,15*60000);
        cache.retryAfter=new Date(clock()+backoff).toISOString();
        console.warn("arXiv 版本元数据暂未取得，保留订阅公告日期。",String(err.message).slice(0,100));
        break;
      }
    } while(remaining && group.next && ![...ids].every(id=>Object.hasOwn(group.papers,id)));
  }

  const latestPublishedBySource=new Map();
  const knownFirst=new Map();
  for (const g of Object.values(cache.groups)) for (const [id,metadata] of Object.entries(g.papers)) knownFirst.set(id,metadata.publishedAt);
  for(const item of content.articles) {
    if (!arxivSource(item.sourceId)) continue;
    const id=paperId(item.url), announcedAt=item.announcedAt ?? item.publishedAt, day=announcedAt.slice(0,10);
    const dayGroup=cache.groups[day+"|"+SETS[item.sourceId]];
    const metadata=dayGroup?.papers[id];
    item.announcedAt=announcedAt;
    item.publishedAt=metadata?.publishedAt ?? knownFirst.get(id) ?? null;
    item.updatedAt=metadata?.updatedAt ?? null;
    item.timelineAt=item.updatedAt ?? announcedAt;
    item.dateKind=!metadata ? "announced" : metadata.version>1 ? "revised" : "published";
    if (metadata) item.version=metadata.version;
    if (item.publishedAt && item.publishedAt>(latestPublishedBySource.get(item.sourceId) ?? "")) latestPublishedBySource.set(item.sourceId,item.publishedAt);
  }
  const items=new Map(content.articles.map(i=>[i.id,i]));
  for(const event of content.events) {
    const members=event.articleIds.map(id=>items.get(id));
    event.latestActivityAt=members.map(a=>a.timelineAt ?? a.publishedAt).filter(Boolean).sort().at(-1) ?? null;
    event.latestPublishedAt=members.map(a=>a.publishedAt).filter(Boolean).sort().at(-1) ?? null;
  }
  return latestPublishedBySource;
}
