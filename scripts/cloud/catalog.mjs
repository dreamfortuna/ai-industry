import { createHash } from "node:crypto";

export const DIRECTORY_URL = "https://raw.githubusercontent.com/ginobefun/BestBlogs/main/opml/bestblogs_wechat2rss_opml_all.opml";
export const hash = value => createHash("sha256").update(value).digest("hex").slice(0, 24);

const arxivPath = /^\/abs\/(?:[a-z.-]+\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?\/?$/i;
const registry = [
  ["rss-arxiv-robotics", "arXiv · 机器人学", "https://rss.arxiv.org/rss/cs.RO", "arxiv.org", arxivPath, "预印本"],
  ["rss-arxiv-hci", "arXiv · 人机交互", "https://rss.arxiv.org/rss/cs.HC", "arxiv.org", arxivPath, "预印本"],
  ["rss-waymo", "Waymo", "https://waymo.com/blog/rss.xml", "waymo.com", /^\/blog\/.+/, "企业披露"],
  ["rss-pony", "小马智行", "https://ir.pony.ai/rss/news-releases.xml", "ir.pony.ai", /^\/news-releases\/news-release-details\/.+/, "企业披露"],
  ["rss-weride", "文远知行", "https://ir.weride.ai/rss/news-releases.xml", "ir.weride.ai", /^\/news-releases\/news-release-details\/.+/, "企业披露"],
  ["rss-uk-ccav", "英国网联与自动驾驶汽车中心", "https://www.gov.uk/government/organisations/centre-for-connected-and-autonomous-vehicles.atom", "www.gov.uk", /^\/(?:government\/(?:news|publications|consultations|speeches|calls-for-evidence|statistics)|guidance|news)\/.+/, "政府文件"],
  ["rss-unitree-sdk", "宇树科技 · SDK", "https://github.com/unitreerobotics/unitree_sdk2/releases.atom", "github.com", /^\/unitreerobotics\/unitree_sdk2\/releases\/tag\/.+$/i, "软件发布"],
  ["rss-apollo-releases", "百度 Apollo", "https://github.com/ApolloAuto/apollo/releases.atom", "github.com", /^\/ApolloAuto\/apollo\/releases\/tag\/.+$/i, "软件发布"],
  ["rss-google-deepmind", "Google DeepMind", "https://deepmind.google/blog/rss.xml", "deepmind.google", /^\/(?:blog|discover\/blog)\/.+/, "团队披露"],
  ["boston-dynamics-blog", "波士顿动力", "https://bostondynamics.com/blog/", "bostondynamics.com", /^\/blog\/[\w-]+\/?$/, "团队披露", "boston"],
  ["xiaomi-robotics-research", "小米机器人研究团队", "https://robotics.xiaomi.com/", "robotics.xiaomi.com", /^\/xiaomi-robotics-[a-z\d-]+\.html$/i, "团队披露", "xiaomi"],
  ["beijing-policy", "北京市人民政府", "https://www.beijing.gov.cn/zhengce/zhengcefagui/", "www.beijing.gov.cn", /^\/zhengce\/zhengcefagui\/\d+\/t\d+_\d+\.html$/, "政府文件", "beijing"],
  ["us-ntsb-press", "美国国家运输安全委员会", "https://www.ntsb.gov/news/press-releases/Pages/default.aspx", "www.ntsb.gov", /^\/news\/press-releases\/Pages\/NR(?:-[\da-z-]+|\d{8})\.aspx$/i, "政府文件", "ntsb"],
  ["wechat-jiqizhixin", "机器之心", "https://wechat2rss.xlab.app/feed/51e92aad2728acdd1fda7314be32b16639353001.xml", "mp.weixin.qq.com", null, "公众号文章"],
  ["wechat-qbitai", "量子位", "https://wechat2rss.xlab.app/feed/7131b577c61365cb47e81000738c10d872685908.xml", "mp.weixin.qq.com", null, "公众号文章"],
  ["wechat-khazix", "数字生命卡兹克", "https://wechat2rss.bestblogs.dev/feed/ff621c3e98d6ae6fceb3397e57441ffc6ea3c17f.xml", "mp.weixin.qq.com", null, "公众号文章"],
  ["ithome-hot", "IT之家", "https://m.ithome.com/rankm/", "m.ithome.com", /^\/html\/\d+\.htm$/, "媒体报道", "ithome"],
  ["wechat-jitu-robots", "计图机器人", "https://mp.weixin.qq.com/mp/appmsgalbum?__biz=MzY4NTI5Mzk4NQ%3D%3D&action=getalbum&album_id=4636367970137767938", "mp.weixin.qq.com", null, "公众号文章", "album"],
  ["wechat-safetrans-tra", "交通安全前沿", "https://mp.weixin.qq.com/mp/appmsgalbum?__biz=MzY5ODE1MDg5Mg%3D%3D&action=getalbum&album_id=4521162309121097729", "mp.weixin.qq.com", null, "公众号文章", "album"],
];
for (const query of ["waymo", "humanoid", "self-driving", "robotaxi"]) {
  const params = new URLSearchParams({tags:"story",query,restrictSearchableAttributes:"title",typoTolerance:"false",hitsPerPage:"35"});
  registry.push([`hn-${query}`, "Hacker News", `https://hn.algolia.com/api/v1/search_by_date?${params}`, "news.ycombinator.com", /^\/item$/, "社区讨论", "hn"]);
}
export const FIXED_SOURCES = registry.map(([id,name,url,host,path,evidence,kind="rss"]) => ({id,name,url,host,path,evidence,kind}));
const byId = new Map(FIXED_SOURCES.map(source => [source.id, source]));
export const INSTITUTIONS = new Map([
  ["xiaomi-robotics-research", /小米机器人|Xiaomi[- ]Robotics/i],
  ["rss-apollo-releases", /百度.{0,8}(?:Apollo|阿波罗)|ApolloAuto|Baidu Apollo/i],
  ["rss-unitree-sdk", /宇树|\bunitree\b/i],
  ["rss-google-deepmind", /DeepMind|Gemini Robotics/i],
  ["boston-dynamics-blog", /波士顿动力|Boston Dynamics/i],
]);

export function decode(text = "") {
  return String(text).replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|apos|quot|nbsp);/gi, (s, raw) => {
    const names = {amp:"&",lt:"<",gt:">",apos:"'",quot:'"',nbsp:" "};
    if (Object.hasOwn(names, raw)) return names[raw];
    const n = Number.parseInt(raw.slice(raw.startsWith("#x") ? 2 : 1),raw.startsWith("#x") ? 16 : 10);
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : s;
  });
}
export function attr(element, name) {
  const match = element.match(new RegExp("(?:^|\\s)" + name + "\\s*=\\s*([\"'])([\\s\\S]*?)\\1","i"));
  return match ? decode(match[2]) : "";
}
export function readPublicDirectory(xml) {
  const sources = new Map();
  for (const [tag] of xml.matchAll(/<outline\b[^>]*>/gi)) {
    const url = attr(tag,"xmlUrl");
    const hex = /^https:\/\/wechat2rss\.bestblogs\.dev\/feed\/([\da-f]{40})\.xml$/.exec(url)?.[1];
    const name = attr(tag,"title") || attr(tag,"text");
    if (!hex || !name.trim() || name.length > 80) continue;
    const id = "wechat-feed-" + hex.slice(0,16);
    sources.set(id,{id,name,url,kind:"rss",evidence:"公众号文章"});
  }
  if (!sources.size) throw new Error("公开公众号目录返回空清单");
  return [...sources.values()];
}
const directoryId = /^wechat-feed-[\da-f]{16}$/;
export function publicSourceName(id) {
  return byId.get(id)?.name ?? (directoryId.test(id) ? "微信公众号" : null);
}
export function publicArticleUrl(id, raw) {
  if (typeof raw !== "string" || !URL.canParse(raw)) return null;
  const s = byId.get(id), u = new URL(raw);
  const wechat = directoryId.test(id) || s?.host === "mp.weixin.qq.com";
  if ((!s && !wechat) || !["http:","https:"].includes(u.protocol) || u.username || u.password || u.port) return null;
  if (u.hostname !== (wechat ? "mp.weixin.qq.com" : s.host)) return null;
  u.protocol = "https:";
  u.hash = "";
  if (wechat) {
    if (/^\/s\/[\w-]+$/.test(u.pathname)) return u.origin + u.pathname;
    const v = new URL(u.origin + "/s");
    const biz = u.searchParams.get("__biz"), mid = u.searchParams.get("mid"), idx = u.searchParams.get("idx");
    if (u.pathname !== "/s" || !/^[\w+/]{1,100}={0,2}$/.test(biz ?? "") || !/^\d{1,20}$/.test(mid ?? "") || !/^\d{1,4}$/.test(idx ?? "")) return null;
    if (s?.kind === "album" && biz !== new URL(s.url).searchParams.get("__biz")) return null;
    for (const k of ["__biz","mid","idx","sn"]) {
      const value = u.searchParams.get(k);
      if (value && (k !== "sn" || /^[\da-f]{1,128}$/i.test(value))) v.searchParams.set(k,value);
    }
    return v.href;
  }
  if (!s.path.test(u.pathname)) return null;
  if (s.kind === "hn") {
    const post = u.searchParams.get("id");
    return /^\d{1,18}$/.test(post ?? "") ? u.origin + "/item?id=" + post : null;
  }
  return u.origin + u.pathname;
}

export function publicIdentity(url) {
  const u = new URL(url);
  if (u.hostname === "mp.weixin.qq.com") u.searchParams.delete("sn");
  if (u.hostname === "arxiv.org") u.pathname = u.pathname.replace(/v\d+$/,"");
  return u.href.replace(/\/$/,"");
}
export function publicOriginal(raw) {
  for (const source of FIXED_SOURCES) {
    if (source.kind === "hn" || source.host === "mp.weixin.qq.com") continue;
    const url = publicArticleUrl(source.id,raw);
    if (url) return url;
  }
  return null;
}
/** Registry controls outbound reads. A citation can point to an article, feed or institutional homepage. */
export function officialSourceForReference(raw) {
  if (typeof raw !== "string" || !URL.canParse(raw)) return null;
  const u=new URL(raw);
  if (!["http:","https:"].includes(u.protocol) || u.username || u.password || u.port) return null;
  u.protocol="https:"; u.hash="";
  const institutionSites = {
    "www.unitree.com":"rss-unitree-sdk","unitree.com":"rss-unitree-sdk","www.apollo.auto":"rss-apollo-releases",
    "apollo.auto":"rss-apollo-releases","deepmind.google":"rss-google-deepmind","bostondynamics.com":"boston-dynamics-blog",
  };
  if (Object.hasOwn(institutionSites,u.hostname) && /^[\/a-z\d_~.%+-]+$/i.test(u.pathname)) {
    const sourceId=institutionSites[u.hostname];
    const article=publicArticleUrl(sourceId,u.href);
    return {sourceId,url:article ?? u.origin+u.pathname,kind:article?"article":"official-site"};
  }
  for (const source of FIXED_SOURCES) {
    if (source.host!==u.hostname || ["album","hn","ithome"].includes(source.kind) || source.host==="mp.weixin.qq.com") continue;
    const article=publicArticleUrl(source.id,u.href);
    if (article) return {sourceId:source.id,url:article,kind:"article"};
    if (u.origin+u.pathname===source.url.split("?")[0]) return {sourceId:source.id,url:source.url,kind:"feed"};
    if (source.host==="github.com") {
      const repository=new URL(source.url).pathname.split("/").slice(0,3).join("/");
      if (u.pathname.replace(/\/$/,"").toLowerCase()===repository.toLowerCase()) return {sourceId:source.id,url:u.origin+repository,kind:"homepage"};
      const organization=repository.split("/").slice(0,2).join("/");
      if (u.pathname.replace(/\/$/,"").toLowerCase()===organization.toLowerCase()) return {sourceId:source.id,url:u.origin+organization,kind:"homepage"};
    } else if (u.pathname==="/" && !["arxiv.org","www.gov.uk","www.beijing.gov.cn","www.ntsb.gov"].includes(u.hostname)) {
      return {sourceId:source.id,url:u.origin+"/",kind:"homepage"};
    }
  }
  return null;
}
export function chooseDirectory(entries, previous, now, cursor = 0) {
  const core = /自动驾驶|智能驾驶|智慧交通|具身|机器人|人因|人机协同|机器之心$|^量子位$|数字生命卡兹克|^晚点AI$|^AI科技评论$|^滴滴技术$|^小米技术$/i;
  const chosen = entries.filter(s => {
    const cursor=previous[s.id];
    return core.test(s.name)
      || (cursor?.verifiedAt && Date.parse(cursor.lastRelevantAt)>=now-28*86400000)
      || (!cursor?.verifiedAt && Date.parse(cursor?.firstRelevantReadAt)>=now-7*86400000);
  });
  const used = new Set(chosen.map(s => s.id));
  const pool = entries.filter(s => !used.has(s.id)).sort((a,b) => a.id.localeCompare(b.id));
  const count = Math.min(6,pool.length);
  for (let i=0; i<count; i++) chosen.push(pool[(cursor+i)%pool.length]);
  return {sources:chosen, cursor:pool.length ? (cursor+count)%pool.length : 0};
}
