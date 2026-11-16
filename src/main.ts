import { Main } from "@freelensapp/extensions";
import { safeStorage, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { CHANNEL, jenkinsStore } from "./store";

class JenkinsMainIpc extends Main.Ipc {}

type Credentials = { baseUrl: string; user: string; token: string };

function base(baseUrl: string | undefined): URL | undefined {
  try {
    return baseUrl ? new URL(baseUrl.replace(/\/?$/, "/")) : undefined;
  } catch {
    return undefined;
  }
}

/** Only paths below the saved Jenkins URL are allowed, so the token never leaves it. */
function resolve(baseUrl: string | undefined, relativePath: string): URL {
  const root = base(baseUrl);
  if (!root) throw new Error("Jenkins URL is not configured (Preferences -> Extensions -> Jenkins Agents)");
  const url = new URL(relativePath.replace(/^\/+/, ""), root);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) {
    throw new Error(`Refusing request outside of ${root.href}`);
  }
  return url;
}

export default class JenkinsAgentsMain extends Main.LensExtension {
  private tokenFile?: string;
  private creds?: Credentials;

  async onActivate() {
    jenkinsStore.loadExtension(this);
    this.tokenFile = path.join(await this.getExtensionFileFolder(), "token.bin");
    this.creds = await this.readCredentials();

    const ipc = JenkinsMainIpc.createInstance(this);

    ipc.handle(CHANNEL.status, () => this.status());

    // The renderer sends URL, user and token together; they are stored encrypted in the main
    // process, so requests never depend on the preferences store being synced to main.
    // An empty token keeps the stored one, `null` removes the credentials.
    ipc.handle(CHANNEL.setToken, async (_event, input: Partial<Credentials> | null) => {
      if (input === null) {
        this.creds = undefined;
      } else {
        const baseUrl = String(input?.baseUrl ?? "").trim();
        const user = String(input?.user ?? "").trim();
        const token = String(input?.token ?? "").trim() || this.creds?.token || "";
        if (!base(baseUrl)) throw new Error("Jenkins URL is missing or invalid");
        if (!user || !token) throw new Error("User and API token are required");
        this.creds = { baseUrl, user, token };
      }
      await this.writeCredentials(this.creds);
      return this.status();
    });

    ipc.handle(CHANNEL.get, async (_event, relativePath: string) => {
      if (!this.creds) {
        throw new Error("No Jenkins credentials saved (Preferences -> Extensions -> Jenkins Agents -> Save)");
      }
      const url = resolve(this.creds.baseUrl, String(relativePath));
      const auth = Buffer.from(`${this.creds.user}:${this.creds.token}`).toString("base64");
      const response = await fetch(url, {
        headers: { Accept: "application/json", Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const hint =
          response.status === 401
            ? " (user or API token rejected; the user must be the Jenkins user id, see <jenkins>/whoAmI)"
            : response.status === 403
              ? " (user lacks permission for this page)"
              : "";
        throw new Error(`Jenkins ${url.pathname} failed (${response.status})${hint}`);
      }
      return response.json();
    });

    ipc.handle(CHANNEL.open, async (_event, relativePath: string) => {
      await shell.openExternal(resolve(this.creds?.baseUrl ?? jenkinsStore.baseUrl, String(relativePath)).href);
    });
  }

  private status() {
    return {
      baseUrl: this.creds?.baseUrl ?? "",
      user: this.creds?.user ?? "",
      hasToken: Boolean(this.creds?.token),
      encrypted: safeStorage.isEncryptionAvailable(),
    };
  }

  private async readCredentials(): Promise<Credentials | undefined> {
    try {
      const data = await fs.readFile(this.tokenFile!);
      if (!safeStorage.isEncryptionAvailable()) return undefined;
      const creds = JSON.parse(safeStorage.decryptString(data));
      return creds?.baseUrl && creds?.user && creds?.token ? creds : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeCredentials(creds: Credentials | undefined) {
    if (!creds) {
      await fs.rm(this.tokenFile!, { force: true });
      return;
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("OS encryption is not available, credentials are kept in memory only");
    }
    await fs.writeFile(this.tokenFile!, safeStorage.encryptString(JSON.stringify(creds)), { mode: 0o600 });
  }
}
