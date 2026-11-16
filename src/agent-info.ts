/**
 * Recognizes Jenkins agent pods (Kubernetes plugin) and resolves the build
 * running on them. Free of Freelens imports so it can be tested with fakes.
 */

export interface PodLike {
  metadata: {
    name: string;
    namespace?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  spec?: { containers?: { name: string; env?: { name: string; value?: string }[] }[] };
}

export interface AgentInfo {
  agentName: string;
  /** Absolute build URL from the pod annotation, if the plugin set one. */
  buildUrl?: string;
  /** Build path relative to the Jenkins root ("job/a/job/b/12/"). */
  buildPath?: string;
  jenkinsUrl?: string;
  label?: string;
}

export interface BuildInfo {
  path: string;
  job: string;
  number?: number;
  displayName: string;
  status: "RUNNING" | "SUCCESS" | "FAILURE" | "UNSTABLE" | "ABORTED" | "NOT_BUILT" | "UNKNOWN";
  timestamp?: number;
  duration?: number;
  estimatedDuration?: number;
}

export type JenkinsGet = (path: string) => Promise<any>;

function env(pod: PodLike, name: string): string | undefined {
  for (const container of pod.spec?.containers ?? []) {
    const value = container.env?.find((e) => e.name === name)?.value;
    if (value) return value;
  }
  return undefined;
}

export function agentInfo(pod: PodLike): AgentInfo | undefined {
  const labels = pod.metadata.labels ?? {};
  const annotations = pod.metadata.annotations ?? {};
  const jenkinsUrl = env(pod, "JENKINS_URL");
  const agentName = env(pod, "JENKINS_AGENT_NAME") ?? env(pod, "JENKINS_NAME");
  const isAgent =
    "jenkins/label" in labels ||
    "kubernetes.jenkins.io/controller" in labels ||
    "buildUrl" in annotations ||
    "runUrl" in annotations ||
    Boolean(agentName && jenkinsUrl);
  if (!isAgent) return undefined;

  const buildUrl = annotations.buildUrl;
  const runUrl = annotations.runUrl;
  return {
    agentName: agentName ?? pod.metadata.name,
    buildUrl,
    buildPath: runUrl ? normalizePath(runUrl) : buildUrl ? pathRelativeTo(buildUrl, jenkinsUrl) : undefined,
    jenkinsUrl,
    label: labels["jenkins/label"],
  };
}

function normalizePath(path: string): string {
  const trimmed = path.replace(/^\/+/, "");
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/** "https://ci/jenkins/job/a/12/" relative to "https://ci/jenkins/" -> "job/a/12/" */
export function pathRelativeTo(url: string, root?: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return normalizePath(url);
  }
  if (root) {
    try {
      const rootPath = new URL(root).pathname.replace(/\/?$/, "/");
      if (path.startsWith(rootPath)) path = path.slice(rootPath.length);
    } catch {
      /* keep path */
    }
  }
  const jobIndex = path.indexOf("job/");
  return normalizePath(jobIndex > 0 && !root ? path.slice(jobIndex) : path);
}

/** "job/folder/job/app/job/main/12/" -> "folder/app/main" */
export function jobName(path: string): string {
  return path
    .split("/")
    .filter(Boolean)
    .filter((segment, i, all) => segment !== "job" && !(i === all.length - 1 && /^\d+$/.test(segment)))
    .map(decodeURIComponent)
    .join("/");
}

function toBuild(path: string, data: any): BuildInfo {
  const status: BuildInfo["status"] = data?.building ? "RUNNING" : data?.result ?? "UNKNOWN";
  return {
    path,
    job: jobName(path),
    number: data?.number,
    displayName: data?.fullDisplayName ?? data?.displayName ?? jobName(path),
    status,
    timestamp: data?.timestamp,
    duration: data?.duration,
    estimatedDuration: data?.estimatedDuration,
  };
}

const BUILD_TREE = "number,result,building,timestamp,duration,estimatedDuration,fullDisplayName,url";

/**
 * Resolves the build for an agent: from the pod annotation if present,
 * otherwise by asking Jenkins what the agent's executors are running.
 */
export async function resolveBuild(info: AgentInfo, get: JenkinsGet): Promise<BuildInfo | undefined> {
  if (info.buildPath) {
    return toBuild(info.buildPath, await get(`${info.buildPath}api/json?tree=${BUILD_TREE}`));
  }
  const computer = await get(
    `computer/${encodeURIComponent(info.agentName)}/api/json?tree=executors[currentExecutable[url,parent[url]]],oneOffExecutors[currentExecutable[url,parent[url]]]`,
  );
  const executables = [...(computer?.executors ?? []), ...(computer?.oneOffExecutors ?? [])]
    .map((e: any) => (e?.currentExecutable?.url || e?.currentExecutable?.parent?.url) as string | undefined)
    .filter(Boolean) as string[];
  if (executables.length === 0) return undefined;
  const path = pathRelativeTo(executables[0], info.jenkinsUrl);
  return toBuild(path, await get(`${path}api/json?tree=${BUILD_TREE}`));
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || ms < 0) return "";
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}
