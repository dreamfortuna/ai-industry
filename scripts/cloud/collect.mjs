import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { DIRECTORY_URL, FIXED_SOURCES, INSTITUTIONS, chooseDirectory, hash, officialSourceForReference, publicArticleUrl, publicIdentity, readPublicDirectory } from "./catalog.mjs";
import { cleanText, makeBatchArticles, rankArticle } from "./ranking.mjs";
import { parseSource } from "./parsers.mjs";
import { arxivSource, enrichArxivDates, pacedArxivReader } from "./arxiv-dates.mjs";

const DAY=86400000;
async function getText(url,headers={}) {
  // All callers construct URLs from the fixed registry or the validated public directory.
  const first=new URL(url);
  let request=first;
  for (let redirects=0; redirects<=3; redirects++) {
    const response=await fetch(request,{headers:{"User-Agent":"ResearchIntelligenceReader/1.0 (+https://dreamfortuna.github.io/ai-industry/)",...headers},
      redirect:"manual",signal:AbortSignal.timeout(16000)});
    if (response.status===304) return {status:304};
    if ([301,302,303,307,308].includes(response.status)) {
      const location=response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("重定向缺少目标");
      request=new URL(location,request);
      if(request.origin!==first.origin || request.username || request.password) throw new Error("忽略跨站重定向");
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      const error=new Error("HTTP "+response.status), retry=response.headers.get("retry-after");
      if (retry) error.retryAfterMs=/^\d+$/.test(retry) ? Number(retry)*1000 : Math.max(0,Date.parse(retry)-Date.now());
      throw error;
    }
    let size=0;
    const chunks=[];
    for await (const chunk of response.body) {
      size+=chunk.length;
      if (size>9*1024*1024) throw new Error("订阅超过大小限制");
      chunks.push(chunk);
    }
    return {status:response.status,text:Buffer.concat(chunks).toString("utf8"),etag:response.headers.get("etag"),lastModified:response.headers.get("last-modified")};
  }
  throw new Error("重定向过多");
}
function conditions(previous) {
  return {...(previous?.etag?{"If-None-Match":previous.etag}:{}),...(previous?.lastModified?{"If-Modified-Since":previous.lastModified}:{})};
}
function errorName(error) {
  return String(error?.cause?.code || error?.message || "抓取失败").slice(0,100);
}
async function parallel(items,fn) {
  const pending=[...items];
  await Promise.all(Array.from({length:Math.min(5,pending.length)},async()=>{
    while (pending.length) await fn(pending.shift());
  }));
}
async function directory(state,now,read) {
  let cache=state.directory;
  let status="cached";
  if (!cache || now-Date.parse(cache.checkedAt)>=12*3600000) {
    try {
      const response=await read(DIRECTORY_URL,conditions(cache));
      if(response.status===304 && !cache) throw new Error("首次读取目录返回 304");
      if(response.status!==304) {
        const entries=readPublicDirectory(response.text);
        cache={xml:response.text,etag:response.etag,lastModified:response.lastModified,count:entries.length};
      }
      cache.checkedAt=new Date(now).toISOString();
      status=response.status===304?"unchanged":"ok";
    } catch (error) {
      status="error";
      console.error("目录抓取失败:",errorName(error));
    }
  }
  const entries=cache?.xml ? readPublicDirectory(cache.xml) : [];
  state.directory=cache;
  return {entries,status};
}
export async function collect(state,{now=Date.now(),read=getText,arxivPause}={}) {
  if(state.version!==1) throw new Error("无法读取采集状态版本");
  const iso=new Date(now).toISOString();
  const catalogRevision=hash(FIXED_SOURCES.map(s=>s.id+" "+s.url).join("\n"));
  const prior=state.sources ?? {};
  const arxivRead=pacedArxivReader(read,state.arxivAccess ??= {},{pause:arxivPause});
  const directoryResult=await directory(state,now,read);
  const selection=chooseDirectory(directoryResult.entries,prior,now,state.exploreCursor ?? 0);
  const sources=FIXED_SOURCES.filter(s=>!INSTITUTIONS.has(s.id)
    || (officialSourceForReference(prior[s.id]?.activationReference?.url)?.sourceId===s.id && now-Date.parse(prior[s.id]?.activatedAt)<28*DAY));
  const fixedNames=new Set(sources.map(s=>s.name));
  // Keep a directory alternative when a primary feed has failed.
  const primaryFailed=new Set(sources.filter(s=>prior[s.id]?.status==="error").map(s=>s.name));
  sources.push(...selection.sources.filter(s=>!fixedNames.has(s.name) || primaryFailed.has(s.name)));
  const states={...prior}, statuses=[], articles=[], relevantText=[], references=new Map();
  const observedArticleUrls=new Set();
  let relevantRows=0;
  async function visit(source) {
    const prev=prior[source.id] ?? {};
    const cursor={...prev,name:source.name,kind:source.kind,evidence:source.evidence,checkedAt:iso};
    let found=0, rawCount=0;
    const relevant=new Map();
    for(const raw of prev.entries ?? []) {
      const a=rankArticle(source,raw,now);
      if(a) relevant.set(publicIdentity(a.url),raw);
    }
    try {
      const needsSecondRead=source.id.startsWith("wechat-feed-") && prev.firstRelevantReadAt && !prev.verifiedAt;
      const fetchListing=arxivSource(source.id) ? arxivRead : read;
      const response=await fetchListing(source.url,needsSecondRead || state.catalogRevision!==catalogRevision ? {} : conditions(prev));
      if(response.status===304 && !prev.lastSuccessAt) throw new Error("首次读取信源返回 304");
      if(response.status===304) {
        cursor.status="unchanged";
      } else {
        const parsed=await parseSource(source,response.text,async url=>(await read(url)).text);
        const {records}=parsed;
        rawCount=parsed.rawCount;
        found=records.length;
        let latest=null;
        for(const r of records) {
          const date=Date.parse(r.publishedAt);
          if (Number.isFinite(date) && date<=now+5*60000 && publicArticleUrl(source.id,r.url)) {
            const stamp=new Date(date).toISOString();
            if (!latest || stamp>latest) latest=stamp;
          }
          const a=rankArticle(source,r,now);
          if(!a) continue;
          const identity=publicIdentity(a.url);
          observedArticleUrls.add(identity);
          relevantRows++;
          const raw={url:a.url,title:a.title,summary:cleanText(r.summary).slice(0,1200),publishedAt:a.publishedAt,
            original:a.original,discussion:a.discussion,references:r.references ?? []};
          relevant.set(identity,raw);
          cursor.lastRelevantAt=iso;
          if(source.id.startsWith("wechat-feed-")) {
            cursor.firstRelevantReadAt ??= iso;
            if(!cursor.verifiedAt && prev.firstRelevantReadAt && iso>prev.firstRelevantReadAt) cursor.verifiedAt=iso;
          }
        }
        if (arxivSource(source.id)) cursor.latestAnnouncedAt=latest ?? prev.latestAnnouncedAt ?? null;
        else cursor.latestPublishedAt=latest ?? prev.latestPublishedAt ?? null;
        cursor.etag=response.etag;
        cursor.lastModified=response.lastModified;
        cursor.status="ok";
        cursor.found=found;
      }
      cursor.lastSuccessAt=iso;
      delete cursor.error;
    } catch (error) {
      cursor.status="error";
      cursor.error=errorName(error);
      console.error(source.id+": "+cursor.error);
    }
    cursor.entries=[...relevant.values()].sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).slice(0,750);
    states[source.id]=cursor;
    for (const raw of cursor.entries) {
      const a=rankArticle(source,raw,now);
      if(a) {
        articles.push(a);
        relevantText.push(a.title+" "+a.summary);
        for(const link of raw.references ?? []) {
          const reference=officialSourceForReference(link.url);
          if(reference && INSTITUTIONS.has(reference.sourceId) && reference.sourceId!==source.id) {
            references.set(reference.sourceId,{...reference,citedBy:a.url});
          }
        }
      }
    }
    statuses.push({id:source.id,name:source.name,status:cursor.status,found,rawCount,lastSuccessAt:cursor.lastSuccessAt ?? null,latestPublishedAt:cursor.latestPublishedAt ?? null});
  }
  await parallel(sources,visit);
  const observed=relevantText.join("\n");
  const institutions=FIXED_SOURCES.filter(s=>references.has(s.id));
  const nominations=FIXED_SOURCES.filter(s=>INSTITUTIONS.get(s.id)?.test(observed) && !references.has(s.id));
  const existing=new Set(sources.map(s=>s.id));
  await parallel(institutions.filter(s=>!existing.has(s.id)),visit);
  for(const source of institutions) {
    states[source.id].activatedAt=iso;
    states[source.id].activationReference=references.get(source.id);
  }
  if(!statuses.some(s=>s.status!=="error")) throw new Error("所有来源抓取失败，保留上一版");
  const validDirectory=new Map(directoryResult.entries.map(s=>[s.id,s]));
  const visited=new Set(statuses.map(s=>s.id));
  for(const [id,cursor] of Object.entries(states)) {
    if(visited.has(id)) continue;
    if(now-Date.parse(cursor.checkedAt)>28*DAY) {delete states[id];continue;}
    const source=validDirectory.get(id) ?? FIXED_SOURCES.find(s=>s.id===id);
    if(!source) continue;
    for(const raw of cursor.entries ?? []) {
      const a=rankArticle(source,raw,now);
      if(a) articles.push(a);
    }
  }
  const content=makeBatchArticles(articles);
  // Ranking uses the public news window. Replace RSS announcement timestamps by the distinct
  // original/version/activity dates before any article, event or source date leaves the collector.
  const originalDates=await enrichArxivDates(content,state,{now,read:arxivRead});
  for (const status of statuses.filter(s=>arxivSource(s.id))) {
    const cursor=states[status.id];
    status.latestAnnouncedAt=cursor.latestAnnouncedAt ?? cursor.entries[0]?.publishedAt ?? null;
    status.latestPublishedAt=originalDates.get(status.id) ?? null;
    cursor.latestPublishedAt=status.latestPublishedAt;
  }
  const metrics={
    parsedSources:statuses.filter(s=>s.status==="ok").length,
    unchangedSources:statuses.filter(s=>s.status==="unchanged").length,
    raw:statuses.reduce((count,s)=>count+s.rawCount,0),
    relevant:relevantRows,unique:observedArticleUrls.size,duplicate:relevantRows-observedArticleUrls.size,
  };
  state.sources=states;
  state.lastBatch={generatedAt:iso,metrics};
  state.catalogRevision=catalogRevision;
  state.exploreCursor=selection.cursor;
  return {version:1,generatedAt:iso,...content,metrics,
    sources:statuses.sort((a,b)=>a.id.localeCompare(b.id)),
    discovery:{directorySize:directoryResult.entries.length,directoryStatus:directoryResult.status,testedPublishers:selection.sources.length,
      verifiedPublishers:directoryResult.entries.filter(s=>states[s.id]?.verifiedAt && now-Date.parse(states[s.id].lastRelevantAt)<28*DAY).length,
      activeInstitutions:institutions.length,nominatedInstitutions:nominations.length}};
}
async function atomic(path,value) {
  await mkdir(dirname(path),{recursive:true});
  const tmp=path+"."+randomUUID()+".tmp";
  try {
    await writeFile(tmp,JSON.stringify(value)+"\n","utf8");
    await rename(tmp,path);
  } finally {await rm(tmp,{force:true});}
}
async function main() {
  const {values}=parseArgs({options:{state:{type:"string"},output:{type:"string"}}});
  if(!values.state || !values.output || resolve(values.state)===resolve(values.output)) throw new Error("需要独立的 --state 和 --output 路径");
  let state;
  try {state=JSON.parse(await readFile(values.state,"utf8"));}
  catch(error){if(error.code!=="ENOENT")throw error;state={version:1,sources:{}};}
  const batch=await collect(state);
  await atomic(values.output,batch);
  await atomic(values.state,state);
  console.log(JSON.stringify({articles:batch.articles.length,events:batch.events.length,sources:batch.sources.length,
    failed:batch.sources.filter(s=>s.status==="error").map(s=>s.id),...batch.metrics,...batch.discovery}));
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(err=>{console.error(errorName(err));process.exitCode=1;});
}
