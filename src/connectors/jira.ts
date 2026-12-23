import { ticketText } from "../detector.ts";
import type { IssueDraft, IssueStatus, IssueTracker, Ticket } from "../types.ts";

export interface JiraConfig {
  /** e.g. https://your-site.atlassian.net */
  baseUrl: string;
  email: string;
  apiToken: string;
  projectKey: string;
  issueType?: string;
  /** Maps your board's status names (lowercase) to Handoff statuses. */
  statusMap?: Record<string, IssueStatus>;
}

const DEFAULT_STATUS_MAP: Record<string, IssueStatus> = {
  "to do": "open",
  open: "open",
  backlog: "open",
  confirmed: "confirmed",
  "approved for agent": "approved_for_agent",
  "in review": "in_review",
  done: "done",
};

const adf = (text: string) => ({
  type: "doc",
  version: 1,
  content: text.split("\n").map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] })),
});

/**
 * Jira Cloud issue tracker (REST API v3).
 * NOT YET TESTED AGAINST A LIVE JIRA SITE: written from the API documentation. Try it on a test board first.
 * Statuses are changed by people on the board, so setStatus only adds a comment.
 */
export function jiraTracker(cfg: JiraConfig): IssueTracker {
  const statusMap = { ...DEFAULT_STATUS_MAP, ...cfg.statusMap };
  const auth = "Basic " + Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString("base64");
  const label = (cause: string) => `handoff-${cause}`;

  async function api(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/rest/api/3${path}`, {
      method,
      headers: { Authorization: auth, Accept: "application/json", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Jira ${method} ${path} failed: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  }

  const toTicket = (issue: any, cause: string): Ticket => ({
    id: issue.key,
    cause,
    status: statusMap[String(issue.fields?.status?.name ?? "").toLowerCase()] ?? "open",
    url: `${cfg.baseUrl.replace(/\/$/, "")}/browse/${issue.key}`,
  });

  return {
    async findOpen(cause) {
      const data = await api("POST", "/search/jql", {
        jql: `project = "${cfg.projectKey}" AND labels = "${label(cause)}" AND statusCategory != Done ORDER BY created DESC`,
        maxResults: 1,
        fields: ["status"],
      });
      const issue = data?.issues?.[0];
      return issue ? toTicket(issue, cause) : null;
    },
    async create(draft: IssueDraft) {
      const created = await api("POST", "/issue", {
        fields: {
          project: { key: cfg.projectKey },
          issuetype: { name: cfg.issueType ?? "Bug" },
          summary: draft.title,
          labels: ["handoff", label(draft.cause)],
          description: adf(ticketText(draft)),
        },
      });
      return { id: created.key, cause: draft.cause, status: "open", url: `${cfg.baseUrl.replace(/\/$/, "")}/browse/${created.key}` };
    },
    async update(id, draft) {
      await api("PUT", `/issue/${id}`, { fields: { summary: draft.title, description: adf(ticketText(draft)) } });
    },
    async get(id) {
      const issue = await api("GET", `/issue/${id}?fields=status,labels,description`);
      const text = (issue.fields?.description?.content ?? [])
        .map((p: any) => (p.content ?? []).map((t: any) => t.text ?? "").join(""))
        .join("\n");
      const cause = (issue.fields?.labels ?? []).find((l: string) => l.startsWith("handoff-"))?.slice("handoff-".length) ?? "other";
      return { ...toTicket(issue, cause), text };
    },
    async setStatus(id, status) {
      await api("POST", `/issue/${id}/comment`, { body: adf(`Handoff: please move this ticket to "${status}".`) });
    },
    async comment(id, text) {
      await api("POST", `/issue/${id}/comment`, { body: adf(text) });
    },
    async linkCase(id, caseRef) {
      await api("POST", `/issue/${id}/comment`, { body: adf(`Handoff: support case ${caseRef} matches this issue.`) });
    },
  };
}

/** Builds a Jira tracker from environment variables, or returns undefined if they are not all set. */
export function jiraFromEnv(env: NodeJS.ProcessEnv = process.env): IssueTracker | undefined {
  const { JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, JIRA_PROJECT_KEY } = env;
  if (!JIRA_BASE_URL || !JIRA_EMAIL || !JIRA_API_TOKEN || !JIRA_PROJECT_KEY) return undefined;
  return jiraTracker({ baseUrl: JIRA_BASE_URL, email: JIRA_EMAIL, apiToken: JIRA_API_TOKEN, projectKey: JIRA_PROJECT_KEY });
}
