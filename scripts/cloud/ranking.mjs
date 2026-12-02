import { hash, publicArticleUrl, publicIdentity, publicOriginal } from "./catalog.mjs";

const rules = [
  ["autonomous-driving", "自动驾驶", /自动驾驶|无人驾驶|辅助驾驶|智能驾驶|无人出租车|智驾|萝卜快跑|小马智行|文远知行|\b(?:waymo|weride|robotaxis?|ADAS|self[- ]driving|driverless|autonom(?:ous|ated) (?:driving|vehicles?|cars?|trucks?)|pony\.ai)\b/i],
  ["humanoid-robots", "人形机器人", /人[形型]机器人|人形整机|宇树|智元机器人|优必选|波士顿动力|\b(?:humanoids?|unitree|agibot|optimus robot|figure (?:0[1-9]|ai)|Boston Dynamics|Apptronik|Agility Robotics)\b/i],
  ["embodied", "具身智能", /具身|物理智能|物理\s*AI|\b(?:embodied (?:AI|intelligence|agents?)|physical AI|robotic manipulation|robot learning|vision[- ]language[- ]action)\b/i],
  ["human-ai-teaming", "人机协同", /人机(?:协同|交互|协作|合作|共驾)|人车共驾|人智协同|人机混行|人机共融|\bhuman[-– ](?:robot|AI|automation|agent) (?:collaboration|interaction|cooperation|team(?:ing|work)?)|\bhuman[- ]in[- ]the[- ]loop\b/i],
  ["safety", "安全与可靠性", /安全|可靠性|失效|险情|事故|碰撞|召回|\b(?:safety|reliability|robustness|collision|crash|recall|hazards?|fail[- ]safe)\b/i],
  ["oversight", "人工监督与接管", /接管|人工监督|远程协助|人工干预|\b(?:takeover|operator intervention|human oversight|remote assistance)\b/i],
  ["human-factors", "人因与效率", /人因|认知负荷|工作负荷|自动化偏误|协作效率|\b(?:human factors|cognitive (?:load|workload)|automation bias|workload|team performance)\b/i],
];
const labels = new Map(rules.map(([slug,label])=>[slug,label]));
const groupTopics = new Set(["autonomous-driving","humanoid-robots","embodied","human-ai-teaming"]);
export function cleanText(input) {
  return String(input ?? "").replace(/\s+/g," ").trim();
}
export function topicTags(text) {
  return rules.filter(([, , pattern])=>pattern.test(text)).map(([slug])=>slug);
}
export function hasScene(text) {
  return topicTags(text).some(t=>groupTopics.has(t));
}
const companySources = new Map([["rss-waymo","autonomous-driving"],["rss-pony","autonomous-driving"],["rss-weride","autonomous-driving"],["rss-apollo-releases","autonomous-driving"],["rss-unitree-sdk","humanoid-robots"]]);
const noise = /招聘合集|直播预告|嘉宾阵容|福利汇总|抽奖|ride rewind|year (?:with|in review)|quarterly (?:financial|earnings)|financial results|share repurchase|investor conference|股东大会|财务业绩/i;

export function rankArticle(source, entry, now) {
  const url = publicArticleUrl(source.id, entry.url), title = cleanText(entry.title).slice(0,400);
  const stamp = Date.parse(entry.publishedAt);
  if (!url || !title || !Number.isFinite(stamp) || stamp < now - 14*86400000 || stamp > now + 5*60000) return null;
  const text = title + " " + cleanText(entry.summary).slice(0,1000);
  const topics = topicTags(text);
  const companyTopic = companySources.get(source.id);
  if (companyTopic && !topics.includes(companyTopic)) topics.push(companyTopic);
  if (!topics.some(t=>groupTopics.has(t)) || noise.test(title)) return null;
  const titleTopics = topicTags(title);
  const evidence = source.evidence;
  const focus = topics.filter(t=>groupTopics.has(t));
  const priorities = ["safety","oversight","human-factors"].filter(t=>topics.includes(t));
  const policy = evidence === "政府文件" || /征求意见稿|正式发布.{0,8}(?:标准|办法)|监管机构|\b(?:proposed regulation|safety standard|regulatory approval)\b/i.test(title);
  const field = /路测|测试场|部署|试点|事故|召回|碰撞|\b(?:deploy(?:s|ed|ment)?|pilot program|crash|recall|collision|investigation)\b/i.test(title);
  const category = evidence === "预印本" ? "paper" : policy ? "policy-standard" : field ? "field-case" : evidence === "社区讨论" ? "opinion" : "industry";
  const firstParty = ["企业披露","团队披露","软件发布","政府文件","预印本"].includes(evidence);
  const discussion = entry.discussion ?? null;
  const engagement = discussion ? Math.min(12, Math.log2(1+(discussion.comments ?? 0))*1.3+Math.log2(1+(discussion.points ?? 0))*0.35) : 0;
  const score = Math.min(100,Math.round(35 + (focus.some(t=>["autonomous-driving","humanoid-robots"].includes(t)) ? 13 : 0) + (titleTopics.some(t=>groupTopics.has(t)) ? 9 : 0) + priorities.length*6 + (firstParty ? 5 : 0) + engagement + Math.max(0,9-(now-stamp)/86400000)));
  topics.push(...(category==="paper"?["papers"]:policy?["policy"]:field?["cases"]:[]));
  const reasonParts = [`涉及${focus.map(t=>labels.get(t)).join("、")}`];
  if (priorities.length) reasonParts.push(`可追踪${priorities.map(t=>labels.get(t)).join("、")}`);
  if (discussion?.comments != null) reasonParts.push(`${discussion.platform} 记录 ${discussion.comments} 条评论`);
  const sourceSummary = cleanText(entry.summary);
  // Listings without an excerpt get an attributed reading note, never invented article details.
  const summary = sourceSummary ? sourceSummary.slice(0,240) : `${source.name}发布的${evidence}，标题涉及${focus.map(t=>labels.get(t)).join("、")}。可打开原文查看具体内容。`;
  return {id:"cloud-"+hash(publicIdentity(url)),title,summary,url,sourceId:source.id,sourceName:source.name,
    publishedAt:new Date(stamp).toISOString(),score,topics,evidence,category,firstParty,reason:reasonParts.join("，")+"。",discussion,
    original: publicOriginal(entry.original ?? "")};
}

/** Shared original links and exact titles can corroborate an event. Do not infer agreement from a shared topic. */
export function makeBatchArticles(candidates) {
  const byId = new Map();
  for (const item of candidates) {
    const previous = byId.get(item.id);
    if (!previous || item.score > previous.score) byId.set(item.id,item);
  }
  const sorted = [...byId.values()].sort((a,b)=>b.score-a.score || b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
  const parents = new Map();
  function root(key) {
    if (!parents.has(key)) parents.set(key,key);
    let head = key;
    while (parents.get(head)!==head) head=parents.get(head);
    parents.set(key,head);
    return head;
  }
  const titles = new Map();
  for (const item of sorted) {
    const key = root(publicIdentity(item.original ?? item.url));
    const normalized = item.title.toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu,"");
    if (normalized.length<16) continue;
    const previous=titles.get(normalized);
    if (previous && Math.abs(Date.parse(item.publishedAt)-Date.parse(previous.publishedAt)) <= 3*86400000) {
      const peer=root(publicIdentity(previous.original ?? previous.url));
      if(peer!==key) parents.set(key,peer);
    } else titles.set(normalized,item);
  }
  const groups = new Map();
  const articles = sorted.map(({original,...item})=>{
    const key="event-"+hash(root(publicIdentity(original ?? item.url)));
    const group=groups.get(key) ?? {key,articleIds:[],sourceNames:new Set(),latestPublishedAt:item.publishedAt};
    group.articleIds.push(item.id);
    group.sourceNames.add(item.sourceName);
    if (item.publishedAt>group.latestPublishedAt) group.latestPublishedAt=item.publishedAt;
    groups.set(key,group);
    return {...item,eventKey:key};
  });
  const events=[...groups.values()].map(({sourceNames,...g})=>({...g,sourceNames:[...sourceNames],sourceCount:sourceNames.size}));
  return {articles,events};
}
