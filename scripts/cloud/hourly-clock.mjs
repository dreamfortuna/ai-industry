import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const REPOSITORY = "dreamfortuna/ai-industry";
const ENVIRONMENT = "research-hourly-clock";
const CLOCK = "hourly-clock.yml";
const REFRESH = "refresh.yml";
const MINUTE = 60_000;
const WAIT_MINUTES = 60;
const FRESH_MINUTES = 55;
const clockName = parent => "Hourly clock after " + (parent || "bootstrap");
const refreshName = id => "Hourly timer " + id;

function assertClockRun(run, id) {
  if (String(run?.id) !== id || run.event !== "workflow_dispatch" || run.head_branch !== "main" ||
      run.path !== ".github/workflows/" + CLOCK || run.repository?.full_name !== REPOSITORY) {
    throw new Error("不是本站 main 分支的备用时钟运行");
  }
}
export function verifyWait(environment, run, id, parentId, now) {
  if (!/^\d+$/.test(id) || (parentId && !/^\d+$/.test(parentId))) throw new Error("运行号无效");
  assertClockRun(run, id);
  if (run.display_title !== clockName(parentId)) throw new Error("时钟运行名称与接班参数不符");
  if (environment?.name !== ENVIRONMENT ||
      !environment.protection_rules?.some(rule => rule.type === "wait_timer" && rule.wait_timer === WAIT_MINUTES)) {
    throw new Error("备用时钟环境缺少 60 分钟等待规则，停止派发");
  }
  const elapsed = now - Date.parse(run.created_at);
  if (!Number.isFinite(elapsed) || elapsed < WAIT_MINUTES * MINUTE) {
    throw new Error("本次运行实际等待不足 60 分钟，停止派发");
  }
  return Math.floor(elapsed / MINUTE);
}

export function refreshDecision(runs, edition, id, now) {
  if (runs.some(r => r.display_title === refreshName(id))) return "already-requested";
  if (runs.some(r => r.status !== "completed")) return "refresh-in-progress";
  const last = Date.parse(edition?.collection?.lastSuccessAt);
  if (edition?.collection?.successfulSources > 0 && Number.isFinite(last) && last <= now && now - last < FRESH_MINUTES * MINUTE) return "publication-fresh";
  // Pages and its CDN can still be switching over just after the deployment completes.
  if (runs.some(r => r.conclusion === "success" && now >= Date.parse(r.updated_at) && now - Date.parse(r.updated_at) < 8 * MINUTE)) return "recent-deployment";
  return "dispatch";
}

export async function tick({id, parentId = "", now = Date.now()}, service) {
  const [environment, current] = await Promise.all([service.environment(), service.run(id)]);
  // Old runs can be re-run manually. A fresh bootstrap is the restart mechanism.
  if (current.run_attempt !== 1) return {clockRunId:id, outcome:"ignored-rerun"};
  const waitedMinutes = verifyWait(environment, current, id, parentId, now);
  if (parentId) {
    if (parentId === id || current.actor?.login !== "github-actions[bot]") throw new Error("接班事件的触发者或上轮编号无效");
    const parent = await service.run(parentId);
    assertClockRun(parent, parentId);
    if (!(Date.parse(parent.created_at) < Date.parse(current.created_at))) throw new Error("上轮时钟时间无效");
  }

  const peers = await service.runs(CLOCK);
  const alreadyContinued = peers.some(r => r.display_title === clockName(id));
  const otherClock = peers.some(r => String(r.id) !== id && r.status !== "completed");
  // One successor is sufficient. Workflow-level concurrency also coalesces simultaneous bootstraps.
  if (!alreadyContinued && !otherClock) await service.dispatch(CLOCK, {parent_run_id:id}, clockName(id));
  const [runs, edition] = await Promise.all([service.runs(REFRESH), service.edition(id)]);
  const action = refreshDecision(runs, edition, id, now);
  if (action === "dispatch") await service.dispatch(REFRESH, {clock_run_id:id}, refreshName(id));
  return {clockRunId:id, parentClockRunId:parentId || null, waitedMinutes,
    successor:alreadyContinued ? "already-requested" : otherClock ? "another-clock-queued" : "dispatched",
    sourceLastSuccessAt:edition?.collection?.lastSuccessAt ?? null, refresh:action};
}

function github(token) {
  const base = "https://api.github.com/repos/" + REPOSITORY + "/";
  const headers = {accept:"application/vnd.github+json", authorization:"Bearer "+token, "user-agent":"research-hourly-clock"};
  async function request(path, body) {
    const res = await fetch(base+path, {method:body ? "POST" : "GET", headers:body ? {...headers,"content-type":"application/json"} : headers,
      ...(body ? {body:JSON.stringify(body)} : {}), redirect:"error", signal:AbortSignal.timeout(15_000)});
    if (!res.ok) {
      const err = new Error("GitHub "+(body ? "POST" : "GET")+" "+path.split("?")[0]+" HTTP "+res.status);
      err.status = res.status;
      throw err;
    }
    return body ? undefined : await res.json();
  }
  const transient = err => err.status == null || err.status === 429 || err.status >= 500;
  async function read(path) {
    for (let attempt=0;;attempt++) {
      try { return await request(path); }
      catch (err) {
        if (attempt === 2 || !transient(err)) throw err;
        await delay(1500 * (attempt+1));
      }
    }
  }
  const runs = async workflow => (await read("actions/workflows/"+workflow+"/runs?branch=main&per_page=100")).workflow_runs;
  return {
    runs,
    environment:() => read("environments/"+ENVIRONMENT),
    run:id => read("actions/runs/"+id),
    async dispatch(workflow, inputs, title) {
      const endpoint = "actions/workflows/"+workflow+"/dispatches";
      const payload = {ref:"main",inputs};
      try { await request(endpoint,payload); }
      catch (err) {
        if (!transient(err)) throw err;
        // An interrupted POST may already have reached GitHub. Check the expected run name before retrying.
        for (let probe=0;probe<3;probe++) {
          await delay(3000);
          if ((await runs(workflow)).some(r => r.display_title === title)) return;
        }
        await request(endpoint,payload);
      }
    },
    async edition(id) {
      try {
        const res = await fetch("https://dreamfortuna.github.io/ai-industry/edition.json?clock="+id,
          {redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15_000)});
        if (!res.ok) throw new Error("HTTP "+res.status);
        return await res.json();
      } catch (err) {
        console.warn("无法核对 Pages 新鲜度，将核对采集运行记录。",err.message);
        return null;
      }
    },
  };
}

async function main() {
  if (process.env.GITHUB_REPOSITORY !== REPOSITORY || process.env.GITHUB_REF !== "refs/heads/main" ||
      !process.env.GITHUB_TOKEN) throw new Error("请在本站 main 的备用时钟工作流中运行");
  const outcome = await tick({id:process.env.GITHUB_RUN_ID,parentId:process.env.CLOCK_PARENT_ID || ""},github(process.env.GITHUB_TOKEN));
  console.log(JSON.stringify(outcome));
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY,"### 备用小时计时器\n\n```json\n"+JSON.stringify(outcome,null,2)+"\n```\n");
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(err=>{console.error(err.message);process.exitCode=1;});
}
