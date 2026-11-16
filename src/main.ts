import { Main } from "@freelensapp/extensions";
import { safeStorage, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { CHANNEL, jenkinsStore } from "./store";

class JenkinsMainIpc extends Main.Ipc {}

function base(): URL | undefined {
  try {
    return jenkinsStore.baseUrl ? new URL(jenkinsStore.baseUrl.replace(/\/?$/, "/")) : undefined;
  } catch {
    return undefined;
  }
}

/** Only paths below the configured Jenkins are allowed, so the token never leaves it. */
function resolve(relativePath: string): URL {
  const root = base();
  if (!root) throw new Error("Jenkins URL is not configured (Preferences -> Extensions -> Jenkins Agents)");
  const url = new URL(relativePath.replace(/^\/+/, ""), root);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) {
    throw new Error(`Refusing request outside of ${root.href}`);
  }
  return url;
}

export default class JenkinsAgentsMain extends Main.LensExtension {
  private tokenFile?: string;
  private token?: string;

  async onActivate() {
    jenkinsStore.loadExtension(this);
    this.tokenFile = path.join(await this.getExtensionFileFolder(), "token.bin");
    this.token = await this.readToken();

    const ipc = JenkinsMainIpc.createInstance(this);

    ipc.handle(CHANNEL.status, () => ({
      baseUrl: jenkinsStore.baseUrl,
      user: jenkinsStore.user,
      hasToken: Boolean(this.token),
      encrypted: safeStorage.isEncryptionAvailable(),
    }));

    ipc.handle(CHANNEL.setToken, async (_event, token: string) => {
      this.token = token || undefined;
      await this.writeToken(token);
      return { hasToken: Boolean(this.token) };
    });

    ipc.handle(CHANNEL.get, async (_event, relativePath: string) => {
      const url = resolve(String(relativePath));
      const headers: Record<string, string> = { Accept: "application/json" };
      if (jenkinsStore.user && this.token) {
        headers.Authorization = `Basic ${Buffer.from(`${jenkinsStore.user}:${this.token}`).toString("base64")}`;
      }
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      if (!response.ok) {
        const hint = response.status === 401 || response.status === 403 ? " (check Jenkins user and API token)" : "";
        throw new Error(`Jenkins ${url.pathname} failed (${response.status})${hint}`);
      }
      return response.json();
    });

    ipc.handle(CHANNEL.open, async (_event, relativePath: string) => {
      await shell.openExternal(resolve(String(relativePath)).href);
    });
  }

  private async readToken(): Promise<string | undefined> {
    try {
      const data = await fs.readFile(this.tokenFile!);
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(data) : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeToken(token: string) {
    if (!token) {
      await fs.rm(this.tokenFile!, { force: true });
      return;
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("OS encryption is not available, token is kept in memory only");
    }
    await fs.writeFile(this.tokenFile!, safeStorage.encryptString(token), { mode: 0o600 });
  }
}
