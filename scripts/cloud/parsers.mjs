import { attr, decode, officialSourceForReference, publicArticleUrl } from "./catalog.mjs";
import { cleanText, hasScene } from "./ranking.mjs";

function plain(text) {
  return cleanText(decode(String(text ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,"$1"))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," "));
}
function tag(block,key) {
  return block.match(new RegExp("<"+key+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+key+">","i"))?.[1] ?? "";
}
/** Extract only verifiable official-site links, without fetching a URL supplied in article text. */
export function citedOrganizations(fragment) {
  const html=decode(String(fragment ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,"$1"));
  const results=new Map();
  const anchors=[...html.matchAll(/<a\b[^>]*>/gi)].map(m=>attr(m[0],"href"));
  const visible=html.replace(/<[^>]+>/g," ");
  for (const [match] of [...anchors,visible].join(" ").matchAll(/https?:\/\/[^\s<>"'\]）)]+/gi)) {
    const reference=officialSourceForReference(match.replace(/[.,;，。；]+$/u,""));
    if(reference) results.set(reference.url,reference);
  }
  return [...results.values()].slice(0,16);
}
function webClass(block, name) {
  return plain(block.match(new RegExp("<[a-z]+[^>]*\\sclass=[\"'][^\"']*\\b"+name+"\\b[^\"']*[\"'][^>]*>([\\s\\S]*?)</","i"))?.[1] ?? "");
}
export function parseFeed(source,xml) {
  if (!/<(?:rss|feed|rdf:RDF)\b/i.test(xml)) throw new Error("返回的内容不是 RSS/Atom");
  const entries=[];
  for (const [,tagName,block] of xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
    const links = [...block.matchAll(/<link\b[^>]*>/gi)].map(m=>m[0]);
    const link = tagName.toLowerCase()==="item" ? plain(tag(block,"link")) : "";
    const atom = links.find(l=>attr(l,"href") && ["","alternate"].includes(attr(l,"rel")));
    const url=link || (atom && attr(atom,"href"));
    const date=plain(tag(block,"pubDate") || tag(block,"published") || tag(block,"dc:date") || tag(block,"updated"));
    const summary=plain(tag(block,"description") || tag(block,"summary")).replace(/^arXiv:[\s\S]{0,180}?Abstract:\s*/i,"");
    const references=citedOrganizations([tag(block,"description"),tag(block,"summary"),tag(block,"content:encoded"),tag(block,"content")].join(" "));
    entries.push({url,title:plain(tag(block,"title")),publishedAt:date,summary,references});
  }
  return entries;
}
export function parseAlbum(source,html) {
  const entries=[];
  for (const match of html.matchAll(/<(li|div)\b([^>]*\bdata-link=[^>]+)>([\s\S]*?)<\/\1>/gi)) {
    if (!/\bjs_album_item\b/.test(attr(match[2],"class"))) continue;
    const seconds=webClass(match[3],"js_article_create_time");
    const stamp=/^\d{10}$/.test(seconds) ? new Date(Number(seconds)*1000).toISOString() : null;
    entries.push({url:attr(match[2],"data-link"),title:attr(match[2],"data-title"),publishedAt:stamp,summary:""});
  }
  if (!entries.length) throw new Error("微信未返回合集文章节点");
  return entries;
}
function hn(json) {
  const response=JSON.parse(json);
  if (!Array.isArray(response.hits)) throw new Error("HN 未返回 hits");
  return response.hits.map(h=>{
    const url="https://news.ycombinator.com/item?id="+h.objectID;
    return {title:h.title,url,original:h.url,publishedAt:h.created_at,summary:"",references:citedOrganizations(h.url),
      discussion:{platform:"Hacker News",url,comments:integer(h.num_comments),points:integer(h.points),rank:null}};
  });
}
function integer(raw) {
  if (raw===null || raw===undefined || !/^\d+$/.test(String(raw).trim())) return null;
  const n=Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}
function dateInPage(html,source) {
  for (const [m] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (/^(?:article:published_time|pubdate|datePublished)$/i.test(attr(m,"property") || attr(m,"name") || attr(m,"itemprop"))) return attr(m,"content");
  }
  const ld=html.match(/"datePublished"\s*:\s*"([^"]+)"/i)?.[1];
  if (ld) return ld;
  if (source.kind==="ithome") {
    const stamp=webClass(html,"news-time").match(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (stamp) return stamp[1]+"-"+stamp[2].padStart(2,"0")+"-"+stamp[3].padStart(2,"0")+"T"+stamp[4].padStart(2,"0")+":"+stamp[5]+":"+(stamp[6] ?? "00")+"+08:00";
  }
  return null;
}
function itRank(html,source) {
  const entries=[];
  const sections=html.split(/(?=<[^>]+\bdata-rank-type=)/i);
  for (const section of sections) {
    const rankType=section.match(/^[^>]*\bdata-rank-type=["']([^"']+)/i)?.[1];
    if (!["day-rank","hot-comment-rank"].includes(rankType)) continue;
    for (const piece of section.split(/(?=\bdata-news-id=)/i).slice(1)) {
      const url=piece.match(/<a\s[^>]*href=["']([^"']+)/i)?.[1];
      const title=webClass(piece,"plc-title");
      if (!publicArticleUrl(source.id,url ?? "")) continue;
      entries.push({url,title,summary:"",publishedAt:null,discussion:{platform:"IT之家",url,comments:integer(webClass(piece,"review-num")),points:null,rank:integer(webClass(piece,"rank-num"))}});
    }
  }
  if (!/\bdata-news-id=/.test(html) || !/\bdata-rank-type=["']day-rank/.test(html)) throw new Error("IT之家列表结构已变化");
  return entries;
}
function officialList(source,html) {
  const entries=new Map();
  for (const [,tag,content] of html.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)) {
    const href=attr(tag,"href");
    if (!href || !URL.canParse(href,source.url)) continue;
    const url=publicArticleUrl(source.id,new URL(href,source.url).href);
    if (!url) continue;
    let title=plain(attr(tag,"title") || content);
    const ownTitle=title.length>=7 && !/^(read more|view more|阅读全文)/i.test(title);
    if (!ownTitle) title="";
    if (!entries.has(url) || title) entries.set(url,{url,title,publishedAt:null,summary:""});
  }
  if (!entries.size && source.kind!=="beijing") throw new Error("未发现受信机构的公开文章链接");
  if (source.kind==="beijing" && !html.includes("default_news")) throw new Error("北京政策列表结构已变化");
  return [...entries.values()];
}
function listing(records) {
  return {records,rawCount:records.length};
}
export async function parseSource(source,text,fetchText) {
  if(source.kind==="rss") return listing(parseFeed(source,text));
  if(source.kind==="album") {
    const first=parseAlbum(source,text);
    const dated=first.filter(r=>r.publishedAt);
    if (dated.length<=1 || dated[0].publishedAt>=dated.at(-1).publishedAt) return listing(first);
    const newest=new URL(source.url);
    newest.searchParams.set("is_reverse","1");
    return listing(parseAlbum(source,await fetchText(newest.href)));
  }
  if(source.kind==="hn") return listing(hn(text));
  if(source.kind==="xiaomi") {
    const entries=[];
    for(const [,anchor,body] of text.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi)) {
      if(!/\bblog-card\b/.test(attr(anchor,"class"))) continue;
      const href=attr(anchor,"href");
      if(!href || !URL.canParse(href,source.url)) continue;
      const url=publicArticleUrl(source.id,new URL(href,source.url).href);
      const date=webClass(body,"blog-card-date"), title=webClass(body,"blog-card-title");
      if(!url || !title || !/^[a-z]{3,9} \d{1,2}, \d{4}$/i.test(date)) continue;
      entries.push({url,title,summary:webClass(body,"blog-card-excerpt"),publishedAt:date+" 00:00 GMT"});
    }
    if(!entries.length) throw new Error("小米机器人研究官网未返回有发布日期的研究项目");
    return listing(entries);
  }
  if(source.kind==="ntsb") {
    const entries=[];
    for (const section of text.split("<!-- END Single News Item -->")) {
      const links=[...section.matchAll(/<a\b[^>]*>/gi)].map(m=>m[0]);
      const article=links.filter(link=>attr(link,"class").split(/\s+/).includes("link-more"))
        .map(link=>attr(link,"href")).filter(href=>href && URL.canParse(href,source.url))
        .map(href=>publicArticleUrl(source.id,new URL(href,source.url).href)).find(Boolean);
      if (!article) continue;
      const title=plain(tag(section,"h3"));
      const date=plain(section.match(/<div\s+class=["']time["'][^>]*>\s*<p>([^<]+)<\/p>/i)?.[1]);
      if (title && date) entries.push({title,url:article,summary:plain(tag(section,"h4")),publishedAt:date+" 00:00 GMT"});
    }
    if (!entries.length) throw new Error("NTSB 公告列表未返回带日期的文章");
    return listing(entries);
  }
  const listed=source.kind==="ithome" ? itRank(text,source) : officialList(source,text);
  const entries=["ithome","beijing"].includes(source.kind) ? listed.filter(entry=>hasScene(entry.title)) : listed;
  const seen=new Map();
  for (const entry of entries) if (!seen.has(entry.url)) seen.set(entry.url,entry);
  const limited=[...seen.values()].slice(0,8);
  const prepared=[];
  for (let i=0;i<limited.length;i+=2) {
    const batch=await Promise.allSettled(limited.slice(i,i+2).map(async entry=>{
      const detail=await fetchText(entry.url);
      const title=entry.title || plain(tag(detail,"h1"));
      const body=tag(detail,"article") || detail.match(/<div\b[^>]*\bid=["'](?:content|paragraph)["'][^>]*>([\s\S]{1,150000}?)(?:<\/article>|<!--\s*end)/i)?.[1] || "";
      return {...entry,title,publishedAt:dateInPage(detail,source),references:citedOrganizations(body)};
    }));
    for (const result of batch) if(result.status==="fulfilled" && result.value.publishedAt) prepared.push(result.value);
  }
  if (limited.length && !prepared.length) throw new Error("文章详情没有可核实的发布时间");
  const details=new Map(prepared.map(entry=>[entry.url,entry]));
  // A day-rank row and a hot-comments row may describe the same story. Fetch details once,
  // keep both observations with their real metrics until the canonical article is counted.
  const records=entries.filter(entry=>details.has(entry.url)).map(entry=>({...entry,...details.get(entry.url),discussion:entry.discussion}));
  return {records,rawCount:listed.length};
}
