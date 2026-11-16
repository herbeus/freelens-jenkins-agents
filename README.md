# freelens-jenkins-agents

Freelens 2.x extension for clusters that run Jenkins agents with the
Kubernetes plugin.

- **Pod details:** a "Jenkins" section on agent pods with job, build number,
  status, running time and links to the build, its console and the agent.
- **Pod menu:** "Jenkins build" opens the build in the browser.
- **Jenkins Agents page** (cluster sidebar): every agent pod in the configured
  namespaces with its job, build and status; click a pod to open its details.

Agent pods are recognized by the plugin's `jenkins/label` label, the `runUrl` /
`buildUrl` annotations or `JENKINS_URL` / `JENKINS_AGENT_NAME` in the `jnlp`
container. Without annotations the build is looked up via
`/computer/<agent>/api/json`.

## Configuration

Preferences -> Extensions -> Jenkins Agents:

- **Jenkins URL**, **User id** and **API token**, then **Save**. The user id is
  the one shown by `<jenkins>/whoAmI` (with some SSO setups a UUID, not the
  login name). The three values are stored together, encrypted with the OS
  keychain (Electron `safeStorage`), and only used by the Freelens main process.
  Requests are restricted to paths below the saved Jenkins URL.
- **Test connection** saves pending changes and calls `whoAmI/api/json`.
- **Agent namespaces** for the Jenkins Agents page (default `buildslaves`)

## Build

    npm install
    npm run build
    npm pack

## Release

Bump `version` in `package.json`, commit, push a matching tag `v<version>`;
the release workflow attaches the `.tgz` to a GitHub release.
