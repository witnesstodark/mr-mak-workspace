import path from 'node:path';
import { readJson, saveJson, sleep } from './util.mjs';
import { projectKey } from './recent-projects.mjs';
import { answerPrompt, readPrompt } from './terminal-prompt.mjs';
import { claudeModels, readStatus, sameModel } from './claude-status.mjs';
import { codexModels } from './codex-models.mjs';

// The chat footer's model and effort menu. Claude Code applies `/model <id>` and
// `/effort <level>` at once when they carry an argument; only a bare command opens
// the picker that the Conversation view would show as a question.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Codex lists more levels per model (ultra, persistent); any level one of its models lists is accepted.
async function knownEffort(agent, effort) {
  return EFFORTS.includes(effort) || (agent === 'codex' && typeof effort === 'string' && (await codexModels()).some(item => item.efforts.includes(effort)));
}
export const validModel = value => typeof value === 'string' && /^[a-z0-9][a-z0-9.\-[\]]{0,80}$/i.test(value);

// The last choice per project folder and agent, kept beside the chats in the state
// folder. A new chat in that folder starts with it; each chat also keeps its own,
// which its next launch or resume passes to the CLI.
const memoryFile = stateDir => path.join(stateDir, 'chat-models.json');
let memoryChain = Promise.resolve();
export async function rememberedChoice(stateDir, cwd, agent) {
  const value = (await readJson(memoryFile(stateDir), {}))?.[projectKey(cwd)]?.[agent];
  return { model: validModel(value?.model) ? value.model : undefined, effort: await knownEffort(agent, value?.effort) ? value.effort : undefined };
}
function remember(stateDir, cwd, agent, choice) {
  memoryChain = memoryChain.catch(() => {}).then(async () => {
    const all = await readJson(memoryFile(stateDir), {});
    const key = projectKey(cwd);
    const entry = { ...all[key]?.[agent], ...choice, at: new Date().toISOString() };
    const next = { ...all, [key]: { ...all[key], [agent]: entry } };
    // The 200 most recently chosen projects.
    const latest = value => Math.max(0, ...Object.values(value || {}).map(item => Date.parse(item?.at) || 0));
    const recent = Object.entries(next).sort(([, a], [, b]) => latest(b) - latest(a)).slice(0, 200);
    await saveJson(memoryFile(stateDir), Object.fromEntries(recent));
  });
  return memoryChain;
}

// Chats whose footer change is being applied. Claude Code's cache warning during the
// switch is answered by Mr. Mak, so the Conversation view does not show it meanwhile.
const switching = new Set();
export const switchingModel = id => switching.has(id);

const SWITCH_QUESTION = /^(?:Switch model|Change effort level)\?$/;
// Claude Code asks before a switch that drops a warm prompt cache: "Your next response
// will be slower and use more tokens". The person already chose in the footer, so Mr.
// Mak confirms that warning. A confirmation a PreModelSwitch hook asks for stays theirs.
export const cacheWarning = prompt => !!prompt && SWITCH_QUESTION.test(String(prompt.question || '').trim()) && (prompt.detail || []).some(line => /next response will be slower/i.test(line)) && !(prompt.detail || []).some(line => /PreModelSwitch hook/i.test(line));

// What Claude Code prints once it has handled the command. Only a success line counts
// as applied; a refusal or silence leaves the previous setting in place. "Kept model as"
// names the current model after the switch was declined or cancelled.
const APPLIED = /Set model to|Set effort level to|Effort level set to/gi;
const FAILED = /Model switch failed|Failed to validate model|Kept model as|not found|isn't available|is not available|not supported/gi;
// Codex 0.177 has `/model --reasoning=<level>`, which keeps the model and confirms with
// "Model changed to <model> <level> for this session only".
const CODEX_FAILED = /Reasoning level '[^']*' is unavailable|Session is still starting|Unrecognized command|Unknown command/gi;
const codexApplied = level => new RegExp(`Model changed to \\S+ ${level} for this session only`, 'gi');
const CLI = { claude: 'Claude Code', codex: 'Codex' };
const count = (screen, pattern) => (screen.match(pattern) || []).length;
// The newest line of the screen that carries a refusal, for the menu to show.
const failureLine = (screen, pattern = FAILED) => screen.split('\n').reverse().find(line => count(line, pattern))?.replace(/^[\s⎿│■•]+/, '').trim().slice(0, 200) || '';

// Paste one command and wait for its result: 'applied', 'failed' (with the CLI's
// line), 'hook' or 'prompt' (a question left to the person) or 'unconfirmed'.
async function runCommand(sessions, id, text, timeout, { applied: APPLIED_NOW = APPLIED, failed: FAILED_NOW = FAILED } = {}) {
  const start = (await sessions.read(id, 150)).screen;
  const before = { applied: count(start, APPLIED_NOW), failed: count(start, FAILED_NOW) };
  sessions.input(id, text, { coordinator: true, submit: true });
  // Enter follows the paste after 500 ms. The CLI may check a model with the server first.
  await sleep(650);
  let answered = false;
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await sleep(150)) {
    const prompt = await readPrompt(sessions, id);
    if (cacheWarning(prompt)) {
      // The cache warning is part of the switch the person asked for. Confirm it once,
      // then keep waiting for the CLI to say whether the switch went through.
      if (!answered) {
        const yes = prompt.options.findIndex(option => /^Yes\b/i.test(option));
        await answerPrompt(sessions, id, prompt.id, yes < 0 ? 0 : yes);
        answered = true;
        await sleep(300);
      }
      continue;
    }
    if (prompt) return { status: SWITCH_QUESTION.test(String(prompt.question || '').trim()) ? 'hook' : 'prompt' };
    const screen = (await sessions.read(id, 150)).screen;
    if (count(screen, FAILED_NOW) > before.failed) return { status: 'failed', line: failureLine(screen, FAILED_NOW) };
    if (count(screen, APPLIED_NOW) > before.applied) return { status: 'applied' };
  }
  return { status: 'unconfirmed' };
}

const reason = (result, what, cli) => result.status === 'failed' ? `${cli} did not change the ${what}${result.line ? `: ${result.line}` : '.'}`
  : result.status === 'unconfirmed' ? `${cli} did not confirm the ${what} change, so the previous ${what} is kept.`
    : `${cli} is asking about this switch in the chat.`;

// Apply a model and/or effort to a running Claude chat, or an effort to a running Codex
// chat, without opening a picker. Only what the CLI confirmed is kept on the chat and remembered for the folder; the
// /effort waits for a confirmed /model. `applied` is true only when every part was.
export async function applyChoice(sessions, stateDir, id, { model, effort } = {}, { timeout = 8000 } = {}) {
  const session = sessions.get(id);
  if (!CLI[session.agent]) throw new Error('This agent changes its model in its own terminal picker.');
  if (session.agent === 'codex' && model !== undefined) throw new Error('Codex changes its model in its own /model picker.');
  if (!session.process) throw new Error('This terminal is stopped. Resume it before changing the model.');
  if (model !== undefined && !validModel(model)) throw new Error('Choose one of the listed models.');
  if (effort !== undefined && !await knownEffort(session.agent, effort)) throw new Error('Choose one of the listed effort levels.');
  if (model === undefined && effort === undefined) throw new Error('Choose a model or an effort level.');
  const conflict = message => Object.assign(new Error(message), { status: 409 });
  if (switching.has(id)) throw conflict('A model change is already being applied to this chat.');
  // Claimed before the checks below wait, so a second request cannot run beside this one.
  switching.add(id);
  const status = {}, confirmed = {};
  let note = null;
  try {
    if (await readPrompt(sessions, id)) throw conflict('Answer the question open in this chat first.');
    if (model !== undefined) {
      const result = await runCommand(sessions, id, `/model ${model}`, timeout);
      status.model = result.status;
      if (result.status === 'applied') confirmed.model = model;
      else note = reason(result, 'model', CLI[session.agent]);
    }
    if (effort !== undefined && (model === undefined || confirmed.model)) {
      if (model !== undefined) await sleep(300);
      const result = session.agent === 'codex'
        ? await runCommand(sessions, id, `/model --reasoning=${effort}`, timeout, { applied: codexApplied(effort), failed: CODEX_FAILED })
        : await runCommand(sessions, id, `/effort ${effort}`, timeout);
      status.effort = result.status;
      if (result.status === 'applied') confirmed.effort = effort;
      else note = reason(result, 'effort', CLI[session.agent]);
    }
  } finally { switching.delete(id); }
  if (Object.keys(confirmed).length) {
    // A Codex choice holds until its next turn ends; the transcript then reports the effort.
    Object.assign(session, confirmed, { applied: { ...session.applied, ...confirmed, at: Date.now(), completion: session.completionVersion } });
    sessions.changed(session);
    await remember(stateDir, session.cwd, session.agent, confirmed);
  }
  const applied = (model === undefined || !!confirmed.model) && (effort === undefined || !!confirmed.effort);
  return { applied, ...confirmed, status, ...(note && { note }) };
}

// What the footer menu offers for a chat.
export async function modelOptions(session) {
  if (session.agent === 'codex') return { agent: 'codex', supported: true, models: await codexModels(), efforts: EFFORTS };
  if (session.agent !== 'claude') return { agent: session.agent, supported: false, models: [], efforts: [] };
  return { agent: 'claude', supported: true, models: await claudeModels(), efforts: EFFORTS };
}

// A chat's stats with the live model and effort: the change confirmed in the footer,
// else what Claude Code's status line reported, else the transcript's model. A Codex
// chat shows its footer effort until its next turn reports one. Other agents keep
// their transcript's.
export async function liveStats(session, read, stateDir) {
  if (session.agent === 'codex' && read?.supported) {
    const applied = session.applied?.effort && session.applied.completion === session.completionVersion ? session.applied.effort : null;
    return applied ? { ...read, effort: applied } : read;
  }
  if (session.agent !== 'claude' || !read?.supported) return read;
  const [status, models] = await Promise.all([readStatus(stateDir, session.id), claudeModels()]);
  // A report from before this terminal started belongs to an earlier run.
  const chat = status.chat && status.chat.at >= (session.startedAt || 0) - 5000 ? status.chat : null;
  const applied = session.applied && (!chat || session.applied.at > chat.at) ? session.applied : null;
  const model = applied?.model || chat?.model?.id || read.model || null;
  const effort = applied?.effort || chat?.effort || read.effort || null;
  const known = models.find(item => sameModel(item.id, model));
  return { ...read, model, effort, modelName: known?.name || chat?.model?.displayName || null };
}
