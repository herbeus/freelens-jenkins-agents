import { Common } from "@freelensapp/extensions";
import { makeObservable, observable } from "mobx";

type Model = { baseUrl: string; user: string; namespaces: string };

/** Non-secret settings; the API token is kept encrypted by the main process. */
export class JenkinsStore extends Common.Store.ExtensionStore<Model> {
  baseUrl = "";
  user = "";
  namespaces = "buildslaves";

  constructor() {
    super({ configName: "jenkins-agents-store", defaults: { baseUrl: "", user: "", namespaces: "buildslaves" } });
    makeObservable(this, { baseUrl: observable, user: observable, namespaces: observable });
  }

  fromStore({ baseUrl, user, namespaces }: Partial<Model>): void {
    this.baseUrl = baseUrl ?? "";
    this.user = user ?? "";
    this.namespaces = namespaces ?? "buildslaves";
  }

  toJSON(): Model {
    return { baseUrl: this.baseUrl, user: this.user, namespaces: this.namespaces };
  }

  get namespaceList(): string[] {
    return this.namespaces.split(/[\s,]+/).filter(Boolean);
  }
}

export const jenkinsStore = new JenkinsStore();

export const CHANNEL = {
  get: "jenkins:get",
  open: "jenkins:open",
  setToken: "jenkins:set-token",
  status: "jenkins:status",
} as const;
