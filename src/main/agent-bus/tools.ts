/**
 * The four agent-bus tools (plan §2.5) as plain service functions over injected dependencies. Each tool has a
 * strict zod input schema with no identity fields: who is calling (project, shell, agent family) comes only
 * from the per-request context the HTTP layer derived from the bearer token and route. Results are short text;
 * refusals are `refused: …` text flagged `refused` so the protocol layer can mark them as errors.
 */
import log from 'electron-log/main';
import { z } from 'zod';
import { CHAT_BODY_MAX, type ChatEntry, type ChatMention } from '@shared/chat';
import { FEEDBACK_LIMITS, type FeedbackReport, type FeedbackSubmitResult } from '@shared/feedback';
import { INTENT_TEXT_MAX } from '@shared/intent';
import type { ChatService } from '../chat/service';
import type { IntentWatcher } from '../chat/intent-watcher';
import { buildAgentReport } from '../feedback/outbox-watcher';
import { limitFor, type RateLimiter } from '../feedback/rate-limit';
import { submitReport, type SubmitDeps, type SubmittedReport } from '../feedback/reporter';
import { SEND_CHAT_STYLE } from './instructions';
import type { AgentFamily, ToolName } from './contract';

/** Who is calling: derived from the token (project, shell) and the route (family), never from tool input. */
export interface BusRequestContext {
  projectId: number;
  shellIndex: number;
  family: AgentFamily;
}

/** A tool's text result; `refused` marks a refusal the agent should treat as an error. */
export interface ToolResult {
  text: string;
  refused?: true;
}

/** One registered tool. `run` re-validates its input, so it is safe to call with unchecked arguments. */
export interface BusTool {
  name: ToolName;
  description: string;
  inputSchema: z.ZodObject;
  run(ctx: BusRequestContext, args: unknown): Promise<ToolResult>;
}

/** Late-bound dependencies: each getter may return undefined while that service is not installed. */
export interface BusToolDeps {
  chat: () => Pick<ChatService, 'append' | 'list'> | undefined;
  intent: () => Pick<IntentWatcher, 'set'> | undefined;
  limiter: () => RateLimiter | undefined;
  runtime: () => { appVersion: string; metaprojectOrigin: string | null };
  submit?: (
    report: FeedbackReport,
    deps: SubmitDeps,
  ) => FeedbackSubmitResult & { submitted?: SubmittedReport };
}

const MAX_RECIPIENTS = 16;
const READ_DEFAULT = 20;
const READ_MAX = 100;
const SAFE_AGENT = /^[a-z][a-z0-9-]{0,31}$/;
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

const mentionSchema = z.strictObject({
  agent: z.string().regex(SAFE_AGENT),
  shell: z.number().int().min(0).max(9999).optional(),
});

const SCHEMAS = {
  send_chat: z.strictObject({
    to: z.array(mentionSchema).min(1).max(MAX_RECIPIENTS),
    body: z.string().max(CHAT_BODY_MAX * 8),
    reply_in: z.string().regex(SAFE_ID).optional(),
  }),
  set_status: z.strictObject({ text: z.string().max(INTENT_TEXT_MAX * 50) }),
  report_issue: z.strictObject({
    type: z.enum(['bug', 'idea']),
    title: z.string().trim().min(1).max(FEEDBACK_LIMITS.titleMax),
    description: z.string().max(FEEDBACK_LIMITS.descriptionMax).optional(),
  }),
  read_chat: z.strictObject({ limit: z.number().int().min(1).max(READ_MAX).optional() }),
} as const;

const refuse = (why: string): ToolResult => ({ text: `refused: ${why}`, refused: true });

function defineTool<S extends z.ZodObject>(
  name: ToolName,
  description: string,
  inputSchema: S,
  handler: (ctx: BusRequestContext, args: z.output<S>) => Promise<ToolResult>,
): BusTool {
  return {
    name,
    description,
    inputSchema,
    run: (ctx, raw) => handler(ctx, inputSchema.parse(raw)),
  };
}

function mentionText(m: ChatMention): string {
  return m.shell === undefined ? `@${m.agent ?? 'all'}` : `@${m.agent ?? 'all'}#${m.shell}`;
}

/** One compact chat line: `ts @from#shell → @to: body`, with the body folded onto one line. */
function chatLine(e: ChatEntry): string {
  const to = e.to.length === 0 ? '@all' : e.to.map(mentionText).join(', ');
  return `${e.ts} @${e.from.agent}#${e.from.shell} → ${to}: ${e.body.replace(/\s*\n\s*/g, ' ')}`;
}

function sendChat(deps: BusToolDeps): BusTool {
  const description = `Post a message to the metaIDE chat. to: who gets it ({"agent":"human"}, a family such as "claude", or "all"; add "shell" for one shell). ${SEND_CHAT_STYLE}`;
  return defineTool('send_chat', description, SCHEMAS.send_chat, async (ctx, args) => {
    if (args.body.trim().length === 0) return refuse('body is empty');
    if (args.body.length > CHAT_BODY_MAX) return refuse(`body over ${CHAT_BODY_MAX} characters`);
    const chat = deps.chat();
    if (!chat) return refuse('chat is unavailable');
    const { entry } = await chat.append({
      projectId: ctx.projectId,
      from: { agent: ctx.family, shell: ctx.shellIndex },
      to: args.to,
      body: args.body,
      ...(args.reply_in !== undefined ? { reply_in: args.reply_in } : {}),
    });
    return { text: `sent (id ${entry.id})` };
  });
}

function setStatus(deps: BusToolDeps): BusTool {
  const description =
    'Set your short "what I am doing" badge in metaIDE (about six words). Latest wins.';
  return defineTool('set_status', description, SCHEMAS.set_status, async (ctx, args) => {
    if (args.text.trim().length === 0) return refuse('text is empty');
    const intent = deps.intent();
    if (!intent) return refuse('status is unavailable');
    const outcome = intent.set(ctx.projectId, {
      agent: ctx.family,
      shell: ctx.shellIndex,
      text: args.text,
    });
    return outcome === 'unknown-project'
      ? refuse('this project is not open in metaIDE')
      : { text: 'status set' };
  });
}

function budgetRefusal(family: AgentFamily, retryAfterMs: number): ToolResult {
  const { max, windowMs } = limitFor({ kind: 'agent', agent: family });
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  return refuse(
    `${max} reports per ${windowMs / 60_000} minutes for ${family}; try again in ~${minutes} min`,
  );
}

function reportIssue(deps: BusToolDeps): BusTool {
  const description =
    'File a metaIDE bug or idea for the metaIDE team. Only for real problems with metaIDE itself.';
  const submit = deps.submit ?? submitReport;
  return defineTool('report_issue', description, SCHEMAS.report_issue, async (ctx, args) => {
    const limiter = deps.limiter();
    if (!limiter) return refuse('reporting is unavailable');
    const decision = limiter.check({ kind: 'agent', agent: ctx.family });
    if (!decision.ok) return budgetRefusal(ctx.family, decision.retryAfterMs);
    const { appVersion, metaprojectOrigin } = deps.runtime();
    const report = buildAgentReport(
      { ...args, agent: ctx.family, shell: ctx.shellIndex },
      { appVersion },
    );
    const result = submit(report, { origin: metaprojectOrigin, limiter });
    if (!result.ok) return refuse(result.message ?? 'report rejected');
    if (result.submitted)
      log.info('[feedback] agent report ready', {
        projectId: ctx.projectId,
        title: result.submitted.ticket.name,
      });
    return { text: 'reported' };
  });
}

function readChat(deps: BusToolDeps): BusTool {
  const description = `Read recent metaIDE chat messages, oldest first (newest last). limit: 1-${READ_MAX}, default ${READ_DEFAULT}.`;
  return defineTool('read_chat', description, SCHEMAS.read_chat, async (ctx, args) => {
    const chat = deps.chat();
    if (!chat) return refuse('chat is unavailable');
    const { entries } = await chat.list({
      projectId: ctx.projectId,
      limit: args.limit ?? READ_DEFAULT,
    });
    return { text: entries.length === 0 ? 'no messages yet' : entries.map(chatLine).join('\n') };
  });
}

/** Builds the four tools, in `TOOL_NAMES` order, over the given dependencies. */
export function createBusTools(deps: BusToolDeps): BusTool[] {
  return [sendChat(deps), setStatus(deps), reportIssue(deps), readChat(deps)];
}
