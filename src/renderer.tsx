import React from "react";
import { Common, Renderer } from "@freelensapp/extensions";
import { observer } from "mobx-react";
import { agentInfo, AgentInfo, BuildInfo, formatDuration, PodLike, resolveBuild } from "./agent-info";
import { CHANNEL, jenkinsStore } from "./store";

const { DrawerItem, DrawerTitle, SubTitle, Input, Icon, MenuItem } = Renderer.Component;
type Pod = Renderer.K8sApi.Pod;

class JenkinsRendererIpc extends Renderer.Ipc {}
let ipc: JenkinsRendererIpc | undefined;

const jenkinsGet = (path: string) => ipc!.invoke(CHANNEL.get, path);
const jenkinsOpen = (path: string) => ipc!.invoke(CHANNEL.open, path).catch((e) => Renderer.Component.Notifications.error(String(e?.message ?? e)));

/** Short-lived cache so lists and details do not hammer Jenkins. */
const cache = new Map<string, { at: number; value: Promise<BuildInfo | undefined> }>();
function cachedBuild(info: AgentInfo, maxAgeMs = 15000): Promise<BuildInfo | undefined> {
  const key = info.buildPath ?? `agent:${info.agentName}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.value;
  const value = resolveBuild(info, jenkinsGet);
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

const STATUS_COLOR: Record<string, string> = {
  RUNNING: "var(--colorInfo)",
  SUCCESS: "var(--colorSuccess)",
  FAILURE: "var(--colorError)",
  UNSTABLE: "var(--colorWarning)",
  ABORTED: "var(--colorVague)",
};

const Status = ({ status }: { status: string }) => (
  <span style={{ color: STATUS_COLOR[status] ?? "inherit", fontWeight: 600 }}>{status}</span>
);

function useBuild(info?: AgentInfo, refreshMs = 0) {
  const [state, setState] = React.useState<{ build?: BuildInfo; error?: string; loading: boolean }>({ loading: true });
  React.useEffect(() => {
    if (!info) return undefined;
    let alive = true;
    const load = () =>
      cachedBuild(info, refreshMs || 15000)
        .then((build) => alive && setState({ build, loading: false }))
        .catch((e) => alive && setState({ error: String(e?.message ?? e), loading: false }));
    load();
    const timer = refreshMs ? setInterval(load, refreshMs) : undefined;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [info?.buildPath, info?.agentName]);
  return state;
}

const link = (label: string, path: string) => (
  <a
    href="#"
    onClick={(e) => {
      e.preventDefault();
      void jenkinsOpen(path);
    }}
  >
    {label}
  </a>
);

/** Section in the pod details drawer. */
const PodJenkinsDetails = (props: Renderer.Component.KubeObjectDetailsProps<Pod>) => {
  const info = React.useMemo(() => agentInfo(props.object as unknown as PodLike), [props.object]);
  const { build, error, loading } = useBuild(info, 10000);
  if (!info) return null;

  return (
    <div>
      <DrawerTitle>Jenkins</DrawerTitle>
      <DrawerItem name="Agent">
        {info.agentName}
        {info.label ? ` (label ${info.label})` : ""}
      </DrawerItem>
      {loading && <DrawerItem name="Build">loading...</DrawerItem>}
      {error && <DrawerItem name="Build">{error}</DrawerItem>}
      {!loading && !error && !build && <DrawerItem name="Build">idle (no build on this agent)</DrawerItem>}
      {build && (
        <>
          <DrawerItem name="Job">{link(build.job, build.path.replace(/\d+\/$/, ""))}</DrawerItem>
          <DrawerItem name="Build">
            {link(`#${build.number ?? "?"}`, build.path)} <Status status={build.status} />
          </DrawerItem>
          <DrawerItem name="Duration">
            {build.status === "RUNNING"
              ? `${formatDuration(Date.now() - (build.timestamp ?? Date.now()))}${build.estimatedDuration ? ` of ~${formatDuration(build.estimatedDuration)}` : ""}`
              : formatDuration(build.duration)}
          </DrawerItem>
          <DrawerItem name="Links">
            {link("Console", `${build.path}console`)} {" | "} {link("Agent", `computer/${encodeURIComponent(info.agentName)}/`)}
          </DrawerItem>
        </>
      )}
    </div>
  );
};

/** Context menu entry on agent pods. */
const PodJenkinsMenu = (props: Renderer.Component.KubeObjectMenuProps<Pod>) => {
  const info = agentInfo(props.object as unknown as PodLike);
  if (!info) return null;
  const open = (): void =>
    void cachedBuild(info)
      .then((build) => jenkinsOpen(build ? build.path : `computer/${encodeURIComponent(info.agentName)}/`))
      .catch((e) => Renderer.Component.Notifications.error(String(e?.message ?? e)));
  return (
    <MenuItem onClick={Common.Util.prevDefault(open)}>
      <Icon material="engineering" interactive={props.toolbar} tooltip="Jenkins build" />
      <span className="title">Jenkins build</span>
    </MenuItem>
  );
};

interface Row {
  pod: Pod;
  info: AgentInfo;
  build?: BuildInfo;
  error?: string;
}

/** Cluster page: all agent pods with their builds; click a pod to open its details. */
const AgentsPage = observer(() => {
  const [rows, setRows] = React.useState<Row[]>([]);
  const [filter, setFilter] = React.useState("");
  const [error, setError] = React.useState<string>();
  const namespaces = jenkinsStore.namespaceList;

  React.useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const lists = await Promise.all(
          namespaces.map((namespace) => Renderer.K8sApi.podsApi.list({ namespace }).then((p) => (p ?? []) as Pod[])),
        );
        const agents = lists
          .flat()
          .map((pod) => ({ pod, info: agentInfo(pod as unknown as PodLike) }))
          .filter((r): r is Row => Boolean(r.info));
        const resolved = await Promise.all(
          agents.map((r) =>
            cachedBuild(r.info)
              .then((build) => ({ ...r, build }))
              .catch((e) => ({ ...r, error: String(e?.message ?? e) })),
          ),
        );
        if (alive) {
          setRows(resolved);
          setError(undefined);
        }
      } catch (e: any) {
        if (alive) setError(String(e?.message ?? e));
      }
    };
    void load();
    const timer = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [namespaces.join(",")]);

  const needle = filter.toLowerCase();
  const visible = rows
    .filter((r) => !needle || `${r.pod.getName()} ${r.build?.job ?? ""} ${r.build?.number ?? ""} ${r.info.label ?? ""}`.toLowerCase().includes(needle))
    .sort((a, b) => (a.build?.job ?? "~").localeCompare(b.build?.job ?? "~"));

  return (
    <div style={{ padding: "12px 16px", overflow: "auto", height: "100%", boxSizing: "border-box" }}>
      <style>{PAGE_CSS}</style>
      <div className="ja-head">
        <h2>Jenkins Agents</h2>
        <span className="ja-dim">namespaces: {namespaces.join(", ") || "-"}</span>
        <input className="ja-filter" placeholder="Filter job, build, pod" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {error && <p style={{ color: "var(--colorError)" }}>{error}</p>}
      <table className="ja-table">
        <thead>
          <tr>
            <th>Job</th>
            <th>Build</th>
            <th>Status</th>
            <th>Running for</th>
            <th>Pod</th>
            <th>Node</th>
            <th>Label</th>
          </tr>
        </thead>
        <tbody>
          {visible.map(({ pod, info, build, error: rowError }) => (
            <tr key={pod.getId()}>
              <td>{build ? link(build.job, build.path.replace(/\d+\/$/, "")) : <span className="ja-dim">{rowError ?? "idle"}</span>}</td>
              <td>{build ? link(`#${build.number ?? "?"}`, build.path) : ""}</td>
              <td>{build ? <Status status={build.status} /> : ""}</td>
              <td>{build?.timestamp ? formatDuration(Date.now() - build.timestamp) : ""}</td>
              <td>
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    Renderer.Navigation.showDetails(pod.selfLink);
                  }}
                >
                  {pod.getName()}
                </a>{" "}
                <span className="ja-dim">{pod.getStatusMessage()}</span>
              </td>
              <td>{pod.getNodeName() ?? ""}</td>
              <td>{info.label ?? ""}</td>
            </tr>
          ))}
          {visible.length === 0 && (
            <tr>
              <td colSpan={7} className="ja-dim">
                No Jenkins agent pods found.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
});

const PAGE_CSS = `
.ja-head { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.ja-head h2 { margin: 0; font-size: 16px; }
.ja-dim { color: var(--textColorTertiary); }
.ja-filter { margin-left: auto; width: 240px; padding: 4px 8px; border-radius: 4px; border: 1px solid var(--inputControlBorder); background: var(--inputControlBackground); color: var(--textColorPrimary); }
.ja-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ja-table th { text-align: left; font-weight: 600; padding: 6px 8px; background: var(--tableHeaderBackground); color: var(--tableHeaderColor); }
.ja-table td { padding: 6px 8px; border-bottom: 1px solid var(--borderFaintColor); vertical-align: top; }
.ja-table tr:hover td { background: var(--tableBgcSelected); }
`;

/** Preferences: URL, user, namespaces in the store; the token goes to main only. */
const Preferences = observer(() => {
  const [status, setStatus] = React.useState<{ baseUrl?: string; user?: string; hasToken?: boolean; encrypted?: boolean }>({});
  const [token, setToken] = React.useState("");
  const [message, setMessage] = React.useState("");
  React.useEffect(() => {
    ipc?.invoke(CHANNEL.status).then(setStatus).catch((): void => undefined);
  }, []);

  const unsaved =
    Boolean(token) || status.baseUrl !== jenkinsStore.baseUrl.trim() || status.user !== jenkinsStore.user.trim();

  /** URL, user and token go to the main process together and are stored there encrypted. */
  const save = async (): Promise<boolean> => {
    try {
      const result = await ipc!.invoke(CHANNEL.setToken, { baseUrl: jenkinsStore.baseUrl, user: jenkinsStore.user, token });
      setStatus(result);
      setToken("");
      setMessage("Saved (token encrypted).");
      return true;
    } catch (e: any) {
      setMessage(String(e?.message ?? e).replace(/^Error invoking remote method [^:]*: (Error: )?/, ""));
      return false;
    }
  };
  const remove = async () => {
    setStatus(await ipc!.invoke(CHANNEL.setToken, null));
    setMessage("Credentials removed.");
  };
  const test = async () => {
    if (unsaved && !(await save())) return;
    try {
      const me = await jenkinsGet("whoAmI/api/json");
      setMessage(`Connected as ${me?.name ?? "?"}${me?.anonymous ? " (anonymous!)" : ""}.`);
    } catch (e: any) {
      setMessage(String(e?.message ?? e).replace(/^Error invoking remote method [^:]*: (Error: )?/, ""));
    }
  };

  const hint = { marginTop: "8px", display: "block" } as const;
  return (
    <section>
      <SubTitle title="Jenkins URL" />
      <Input theme="round-black" value={jenkinsStore.baseUrl} placeholder="https://jenkins.example.com/" onChange={(v) => (jenkinsStore.baseUrl = v)} />
      <div style={{ minHeight: "20px" }} />
      <SubTitle title="User id" />
      <Input theme="round-black" value={jenkinsStore.user} placeholder="Jenkins user id (see <jenkins>/whoAmI)" onChange={(v) => (jenkinsStore.user = v)} />
      <div style={{ minHeight: "20px" }} />
      <SubTitle title="API token" />
      <Input
        theme="round-black"
        type="password"
        value={token}
        placeholder={status.hasToken ? "******** (stored, type to replace)" : "Jenkins API token"}
        onChange={setToken}
        onKeyDown={(e: React.KeyboardEvent) => e.key === "Enter" && void save()}
      />
      <span style={hint}>
        URL, user and token are stored together, encrypted with the OS keychain
        {status.encrypted === false ? " (not available here!)" : ""}, and only used by the main process.
      </span>
      <div style={{ minHeight: "20px" }} />
      <button className="Button primary" onClick={() => void save()}>
        Save
      </button>{" "}
      <button className="Button" onClick={() => void test()}>
        Test connection
      </button>{" "}
      {status.hasToken && (
        <button className="Button" onClick={() => void remove()}>
          Remove credentials
        </button>
      )}
      <span style={hint}>{message || (unsaved ? "Unsaved changes." : status.hasToken ? `Saved for ${status.user}.` : "Not saved yet.")}</span>
      <div style={{ minHeight: "20px" }} />
      <SubTitle title="Agent namespaces" />
      <Input theme="round-black" value={jenkinsStore.namespaces} placeholder="buildslaves" onChange={(v) => (jenkinsStore.namespaces = v)} />
      <span style={hint}>Comma separated namespaces listed on the Jenkins Agents page.</span>
    </section>
  );
});

export default class JenkinsAgentsRenderer extends Renderer.LensExtension {
  kubeObjectDetailItems = [
    {
      kind: "Pod",
      apiVersions: ["v1"],
      priority: 5,
      components: { Details: (props: Renderer.Component.KubeObjectDetailsProps<Pod>) => <PodJenkinsDetails {...props} /> },
    },
  ];

  kubeObjectMenuItems = [
    {
      kind: "Pod",
      apiVersions: ["v1"],
      components: { MenuItem: (props: Renderer.Component.KubeObjectMenuProps<Pod>) => <PodJenkinsMenu {...props} /> },
    },
  ];

  clusterPages = [{ id: "agents", components: { Page: () => <AgentsPage /> } }];

  clusterPageMenus = [
    {
      target: { pageId: "agents" },
      title: "Jenkins Agents",
      components: { Icon: () => <Icon material="engineering" /> },
    },
  ];

  appPreferences = [
    {
      title: "Jenkins Agents",
      components: { Input: () => <Preferences />, Hint: () => <span /> },
    },
  ];

  onActivate() {
    jenkinsStore.loadExtension(this);
    ipc = JenkinsRendererIpc.createInstance(this);
  }
}
