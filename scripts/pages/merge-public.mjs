import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { beijingDate } from "../../packages/contracts/src/time.ts";
import { publicArticleUrl, publicIdentity } from "../cloud/catalog.mjs";

const DAY = 86400000;
const hash = value => createHash("sha256").update(value).digest("hex").slice(0, 16);
const text = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const time = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function paperDates(record, previous) {
  const kind = record.dateKind;
  const verified = kind === "published" || kind === "revised";
  // Older RSS snapshots placed the announcement in publishedAt. Only an identified Atom record establishes v1.
  const publishedAt = (kind ? time(record.publishedAt) : null) ?? (previous?.dateKind ? time(previous.publishedAt) : null);
  const updatedAt = (kind ? time(record.updatedAt) : null) ?? time(previous?.updatedAt);
  const rss = (record.sourceId ?? record.source?.id ?? "").startsWith("rss-arxiv-");
  const announcedAt = time(record.announcedAt) ?? time(previous?.announcedAt) ?? (!kind && rss ? time(record.publishedAt) : null);
  const version = count(record.version) || count(previous?.version) || null;
  if ((verified || (!kind && previous?.updatedAt)) && (updatedAt || publishedAt)) {
    const revised = kind === "revised" || (updatedAt && publishedAt && updatedAt > publishedAt) || version > 1;
    return {publishedAt, updatedAt, announcedAt, version, timelineAt: updatedAt ?? publishedAt, dateKind: revised ? "revised" : "published"};
  }
  const timelineAt = announcedAt ?? time(record.discoveredAt) ?? time(record.timelineAt);
  return {publishedAt, updatedAt, announcedAt, version, timelineAt, dateKind: announcedAt ? "announced" : "recorded"};
}
const isArxiv = url => new URL(url).hostname === "arxiv.org";

function discussionOf(entry) {
  if (!entry || !["IT之家", "Hacker News"].includes(entry.platform)) return null;
  const url = publicArticleUrl(entry.platform === "IT之家" ? "ithome-hot" : "hn-robotaxi", entry.url);
  if (!url) return null;
  const comments = count(entry.comments), points = count(entry.points), rank = count(entry.rank);
  if (comments === null && points === null && !rank) return null;
  return { platform: entry.platform, url, comments, points, rank: rank || null };
}

function projectCandidate(article, topics, generatedAt, known) {
  const url = publicArticleUrl(article.sourceId, article.url);
  const title = text(article.title, 500);
  if (!url || !title || !/^[\w-]{1,96}$/.test(article.id)) return null;
  const dates = isArxiv(url) ? paperDates(article, known.get(publicIdentity(url)))
    : {publishedAt: time(article.publishedAt), timelineAt: time(article.publishedAt)};
  if (!dates.timelineAt) return null;
  const links = [...new Set(article.topics)].map(slug => topics.get(slug)).filter(Boolean).map(({slug, name}) => ({slug, name}));
  if (!links.length) return null;
  return {
    id: article.id, title, originalTitle: null, summary: text(article.summary, 900) || null, reason: text(article.reason, 300) || null,
    source: {id: article.sourceId, name: text(article.sourceName, 100)}, links: {original: url},
    ...dates, discoveredAt: generatedAt, category: article.category, tags: links.map(t => t.name),
    channel: "news", selected: false, score: null, x: null, readingMode: "summary-only",
    topics: links, tagTopics: Object.fromEntries(links.map(t => [t.name, t.slug])),
    reviewStage: "candidate", evidence: text(article.evidence, 80), priority: Math.min(100, Math.max(0, Number(article.score) || 0)),
    discussion: discussionOf(article.discussion), firstParty: article.firstParty === true, eventKey: text(article.eventKey, 100),
  };
}

function hotStories(batch, byBatchId, now) {
  const entries = [], storyItems = {};
  for (const event of batch.events ?? []) {
    const articles = event.articleIds.map(id => byBatchId.get(id)).filter(Boolean);
    const lead = articles[0];
    const activity = time(event.latestActivityAt ?? event.latestPublishedAt);
    if (!lead || !activity || now - Date.parse(activity) > 2 * DAY) continue;
    const signals = articles.map(i => i.discussion).filter(Boolean);
    const sourceNames = [...new Set(articles.map(i => i.source.name))];
    const best = signals.sort((a, b) => (b.comments ?? 0) - (a.comments ?? 0) || (b.points ?? 0) - (a.points ?? 0))[0];
    if (sourceNames.length < 2 && !((best?.comments ?? 0) >= 3 || (best?.points ?? 0) >= 5 || (best?.rank && best.rank <= 20))) continue;
    const heat = Math.round(Math.log2(1 + (best?.comments ?? 0)) * 12 + Math.log2(1 + (best?.points ?? 0)) * 3 +
      (best?.rank ? Math.max(1, 20 - best.rank) : 0) + Math.log2(sourceNames.length) * 10);
    if (!heat) continue;
    const key = "event-" + hash(event.key);
    storyItems[key] = lead.id;
    entries.push({rank: 0, story: {publicId: key, title: lead.title}, heat, trend: "unknown", trendPct: null,
      badges: [], participantCount: 0, sourceCount: sourceNames.length, sourceNames, spark: [], participants: [],
      summary: lead.summary, latest: null, cover: null, discussion: best ?? null});
  }
  entries.sort((a, b) => b.heat - a.heat || a.story.publicId.localeCompare(b.story.publicId));
  return {storyItems, hot: {entries: entries.slice(0, 10).map((e, i) => ({...e, rank: i + 1})),
    computedAt: entries.length ? batch.generatedAt : null, windowHours: 48}};
}

/** Only a verified editorial withdrawal may erase an approved article across runs. */
export function mergePublicEdition(seed, previous, editorial, batch) {
  const lastSuccessAt = time(batch.generatedAt);
  const successful = batch.sources.filter(s => ["ok", "unchanged"].includes(s.status));
  if (!lastSuccessAt || !successful.length) throw new Error("No successful public collection");
  const now = Date.parse(lastSuccessAt);
  const approved = editorial ?? seed;
  const topics = new Map(approved.topics.topics.map(t => [t.slug, t]));
  const prior = previous ?? seed;
  const known = new Map(prior.items.map(i => [publicIdentity(i.links.original), i]));
  const byUrl = new Map(), byBatchId = new Map();
  const withdrawn = new Set([...(prior.withdrawn ?? []), ...(editorial?.withdrawn ?? [])]);
  if (editorial) {
    for (const i of editorial.items) withdrawn.delete(hash(publicIdentity(i.links.original)));
  }
  const confirmed = new Map();
  for (const i of [...seed.items, ...prior.items, ...approved.items]) {
    const key = publicIdentity(i.links.original);
    if (i.reviewStage !== "candidate" && !withdrawn.has(hash(key))) confirmed.set(key, i);
  }
  for (const i of prior.items) {
    const key = publicIdentity(i.links.original);
    if (i.reviewStage === "candidate" && !withdrawn.has(hash(key))) {
      const dates = isArxiv(key) ? paperDates(i, i) : {};
      const retained = {...i, ...dates};
      if (now - Date.parse(retained.timelineAt) <= 90 * DAY) byUrl.set(key, retained);
    }
  }
  let newArticles = 0;
  for (const article of batch.articles) {
    const i = projectCandidate(article, topics, lastSuccessAt, known);
    if (!i) continue;
    const key = publicIdentity(i.links.original);
    if (withdrawn.has(hash(key))) continue;
    if (!known.has(key) && !byUrl.has(key)) newArticles++;
    i.discoveredAt = known.get(key)?.discoveredAt ?? lastSuccessAt;
    byUrl.set(key, i);
    byBatchId.set(article.id, i);
  }
  const aliasCandidates = {...prior.aliases};
  for (const [key, i] of confirmed) {
    const candidate = byUrl.get(key);
    if (candidate && candidate.id !== i.id) aliasCandidates[candidate.id] = i.id;
    const source = candidate && i.source.name === "微信公众号" ? candidate.source : i.source;
    const priorPaper = known.get(key);
    const dates = isArxiv(key) ? paperDates(candidate ?? (priorPaper?.dateKind ? priorPaper : i), priorPaper) : {};
    byUrl.set(key, {...i, ...dates, source, reviewStage: "reviewed", discussion: candidate?.discussion ?? priorPaper?.discussion ?? null, eventKey: candidate?.eventKey ?? priorPaper?.eventKey});
  }
  // Within a Beijing day put the most relevant and widely discussed items first.
  const items = [...byUrl.values()].sort((a, b) => b.timelineAt.localeCompare(a.timelineAt) || a.id.localeCompare(b.id));
  const itemIds = new Set(items.map(i => i.id));
  const aliases = Object.fromEntries(Object.entries(aliasCandidates).filter(([, id]) => itemIds.has(id)));
  const home = items.filter(i => i.selected || i.reviewStage === "candidate").sort((a, b) =>
    beijingDate(b.timelineAt).localeCompare(beijingDate(a.timelineAt)) || (b.priority ?? 101) - (a.priority ?? 101) || b.timelineAt.localeCompare(a.timelineAt));
  const groups = new Map();
  for (const i of home) {
    const key = i.eventKey || "a" + i.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  }
  const cards = [...groups.entries()].map(([key, members]) => {
    const lead = members.find(i => i.selected) ?? members[0];
    return {key, id: lead.id, anchorAt: members[0].timelineAt, memberIds: members.map(i => i.id)};
  });
  const topicIndex = approved.topics.topics.map(t => {
    const matches = home.filter(i => i.topics.some(link => link.slug === t.slug));
    const latest = matches[0];
    return {...t, total: matches.length, recent: matches.filter(i => now - Date.parse(i.timelineAt) <= 30 * DAY).length,
      indexable: !!latest, latest: latest ? {id: latest.id, title: latest.title, at: latest.timelineAt} : null};
  });
  for (const [id, candidate] of byBatchId) byBatchId.set(id, byUrl.get(publicIdentity(candidate.links.original)));
  const {storyItems, hot} = hotStories(batch, byBatchId, now);
  const metricKeys = ["parsedSources", "unchangedSources", "raw", "relevant", "unique", "duplicate"];
  const metrics = batch.metrics && Object.fromEntries(metricKeys.map(key => [key, batch.metrics[key]]));
  if (metrics && metricKeys.some(key => !Number.isSafeInteger(metrics[key]) || metrics[key] < 0)) throw new Error("Invalid collection counters");
  const firstPartyIds = [...new Set([...approved.firstPartyIds, ...items.filter(i => i.firstParty).map(i => i.id)])].filter(id => itemIds.has(id));
  return {items, aliases, cards, withdrawn: [...withdrawn], firstPartyIds, topics: {...approved.topics, topics: topicIndex}, hot, storyItems, reports: approved.reports,
    freshness: items.reduce((last, i) => i.discoveredAt > last ? i.discoveredAt : last, approved.freshness),
    collection: {lastSuccessAt, latestPublishedAt: items.map(i => time(i.publishedAt)).filter(Boolean).sort().at(-1) ?? null,
      attemptedSources: batch.sources.length, successfulSources: successful.length,
      failedSources: batch.sources.length - successful.length, newArticles, ...(metrics ? {metrics} : {})}};
}

const escapeHtml = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export function updateFrontPage(html, edition, snapshot) {
  const byId = new Map(edition.items.map(i => [i.id, i]));
  const rows = edition.cards.slice(0, 40).map(card => {
    const i = byId.get(card.id);
    const label = {published:"首版", revised:"修订", announced:"arXiv 公告", recorded:"收录"}[i.dateKind] ?? "发表";
    return '<article><h2><a href="' + escapeHtml(i.links.original) + '">' + escapeHtml(i.title) +
      '</a></h2><p>' + escapeHtml(i.source.name) + ' · ' + label + ' ' + escapeHtml(i.dateKind ? i.timelineAt : i.publishedAt) + '</p><p>' + escapeHtml(i.summary) + '</p></article>';
  }).join("");
  if (!html.includes('name="edition"') || !html.includes("<noscript>")) throw new Error("Missing edition template");
  return html.replace(/<meta name="edition" content="[^"]*">/, '<meta name="edition" content="' + hash(snapshot) + '">')
    .replace(/<noscript>[\s\S]*?<\/noscript>/, () => "<noscript><main><h1>智能协同安全研究情报站</h1>" + rows + "</main></noscript>");
}

async function optionalJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
if (import.meta.main) {
  const {values: v} = parseArgs({options: Object.fromEntries(["batch", "seed", "previous", "editorial", "destination"].map(k => [k, {type: "string"}]))});
  const [seed, previous, editorial, batch] = await Promise.all([v.seed, v.previous, v.editorial, v.batch].map(optionalJson));
  const edition = mergePublicEdition(seed, previous, editorial, batch);
  const json = JSON.stringify(edition), front = join(v.destination, "index.html");
  const html = updateFrontPage(await readFile(front, "utf8"), edition, json);
  await Promise.all([writeFile(front, html), writeFile(join(v.destination, "edition.json"), json)]);
  console.log(JSON.stringify({...edition.collection, articles: edition.items.length, cards: edition.cards.length, rankedEvents: edition.hot.entries.length}));
}
