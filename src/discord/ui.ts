import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Message } from 'discord.js';
import type { AgentRunner } from '../agent-runner.js';
import { TIMEOUT_EXTEND_ENABLED } from '../constants.js';

/** 残り時間を mm:ss でフォーマット */
export function formatRemaining(remainingMs: number): string {
  const sec = Math.max(0, Math.floor(remainingMs / 1000));
  const mm = Math.floor(sec / 60);
  const ss = sec % 60;
  return `${mm}:${String(ss).padStart(2, '0')}`;
}

/** 処理中に表示するボタン群 (Stop / 延長 / 残り MM:SS の順) */
export function createProcessingButtons(timeout?: {
  remainingMs: number;
  canExtend: boolean;
  extendEnabled: boolean;
}): ActionRowBuilder<ButtonBuilder> {
  const row = new ActionRowBuilder<ButtonBuilder>();
  row.addComponents(
    new ButtonBuilder().setCustomId('xangi_stop').setLabel('Stop').setStyle(ButtonStyle.Secondary)
  );
  if (timeout) {
    const isWarn = timeout.remainingMs <= 30_000;
    if (timeout.extendEnabled) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId('xangi_extend')
          .setLabel('延長')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(!timeout.canExtend)
      );
    }
    row.addComponents(
      new ButtonBuilder()
        .setCustomId('xangi_timeout_display')
        .setLabel(`⏱ ${formatRemaining(timeout.remainingMs)}`)
        .setStyle(isWarn ? ButtonStyle.Danger : ButtonStyle.Secondary)
        .setDisabled(true)
    );
  }
  return row;
}

/**
 * 処理中の Discord 返信メッセージ管理 (タイムアウト UI 更新用)
 * channelId -> { message, intervalId }。runner の timeout-* イベントで
 * 残り時間ボタンと +5m ボタンを含むコンポーネント行を 10 秒間隔で edit する。
 *
 * processPrompt() と runner listener 双方からアクセスするため、
 * モジュール最上位に置く (xangi は 1 process = 1 Discord client なので共有しても安全)。
 */
export type DiscordProcessingEntry = { message: Message; intervalId?: NodeJS.Timeout };
export const discordProcessingMessages = new Map<string, DiscordProcessingEntry>();
export const discordToolHistoryByMessageId = new Map<string, string[]>();

/** チャンネルの現在のタイムアウト状態から Discord UI 用に整形 */
export function getDiscordTimeoutInfoFor(
  agentRunner: AgentRunner,
  channelId: string
): { remainingMs: number; canExtend: boolean; extendEnabled: boolean } | undefined {
  const state = agentRunner.getTimeoutState?.(channelId);
  if (!state?.active || state.timeoutAt == null) return undefined;
  const remainingMs = Math.max(0, state.timeoutAt - Date.now());
  // 「延長 = 残り時間を 2 倍」なので、残り時間を一度加算しても max を越えないか判定
  const canExtend =
    state.maxTimeoutAt != null && state.timeoutAt + remainingMs <= state.maxTimeoutAt;
  return { remainingMs, canExtend, extendEnabled: TIMEOUT_EXTEND_ENABLED };
}

/**
 * モデル切替プリセット (customId -> 実モデル名)。
 * idle ボタン描画と click ハンドラ (slash-commands.ts) で共有する。
 * model 値は `claude --model` にそのまま渡る full name。
 */
export const MODEL_PRESETS = [
  { id: 'xangi_set_model_opus48', label: 'Opus 4.8', model: 'claude-opus-4-8' },
  { id: 'xangi_set_model_opus47', label: 'Opus 4.7', model: 'claude-opus-4-7' },
] as const;

/**
 * Thinking Effort 切替プリセット (customId -> `--effort` 値)。
 * effort 値は `claude --effort` が受理する low/medium/high/xhigh/max のサブセット。
 */
export const EFFORT_PRESETS = [
  { id: 'xangi_set_effort_xhigh', label: 'Extra High', effort: 'xhigh' },
  { id: 'xangi_set_effort_high', label: 'High', effort: 'high' },
  { id: 'xangi_set_effort_medium', label: 'Medium', effort: 'medium' },
] as const;

/**
 * 完了後 (idle 状態) に表示するボタン群。
 * 1 行目: New (+ Tools) / 2 行目: モデル切替 / 3 行目: Thinking Effort 切替。
 * current を渡すと現在の選択肢を Primary でハイライトする。
 */
export function createCompletedButtons(options?: {
  showTools?: boolean;
  current?: { model?: string; effort?: string };
}): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  const current = options?.current;

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('xangi_new').setLabel('New').setStyle(ButtonStyle.Secondary)
  );
  if (options?.showTools) {
    actionRow.addComponents(
      new ButtonBuilder()
        .setCustomId('xangi_tools')
        .setLabel('Tools')
        .setStyle(ButtonStyle.Secondary)
    );
  }
  rows.push(actionRow);

  // モデル切替行
  const modelRow = new ActionRowBuilder<ButtonBuilder>();
  for (const p of MODEL_PRESETS) {
    modelRow.addComponents(
      new ButtonBuilder()
        .setCustomId(p.id)
        .setLabel(p.label)
        .setStyle(current?.model === p.model ? ButtonStyle.Primary : ButtonStyle.Secondary)
    );
  }
  rows.push(modelRow);

  // Thinking Effort 切替行
  const effortRow = new ActionRowBuilder<ButtonBuilder>();
  for (const p of EFFORT_PRESETS) {
    effortRow.addComponents(
      new ButtonBuilder()
        .setCustomId(p.id)
        .setLabel(p.label)
        .setStyle(current?.effort === p.effort ? ButtonStyle.Primary : ButtonStyle.Secondary)
    );
  }
  rows.push(effortRow);

  return rows;
}

/**
 * runner の timeout-* イベントを Discord 処理中メッセージのボタン更新に紐付ける。
 * main() 起動シーケンスから一度だけ呼ぶ。
 */
export function registerDiscordTimeoutUi(agentRunner: AgentRunner): void {
  /** 処理中メッセージの components を最新のタイムアウト状態に合わせて edit */
  const refreshDiscordProcessingButtons = (channelId: string): void => {
    const entry = discordProcessingMessages.get(channelId);
    if (!entry) return;
    const info = getDiscordTimeoutInfoFor(agentRunner, channelId);
    if (!info) return; // active でなければ何もしない (timeout-cleared で別途片付ける)
    entry.message
      .edit({ components: [createProcessingButtons(info)] })
      .catch((e) => console.warn('[xangi] Failed to refresh processing buttons:', e?.message));
  };

  const runnerEmitter = agentRunner as unknown as {
    on?: (e: string, l: (p: unknown) => void) => void;
  };
  if (typeof runnerEmitter.on !== 'function') return;

  runnerEmitter.on('timeout-started', (payload: unknown) => {
    const p = payload as { channelId?: string };
    if (!p.channelId) return;
    const entry = discordProcessingMessages.get(p.channelId);
    if (!entry) return; // Discord 経由でなければ無視 (web/slack 等は別経路)
    // 初回描画
    refreshDiscordProcessingButtons(p.channelId);
    // 10 秒ごとの補完用 dedicated interval。
    // 通常は processPrompt の thinking/stream interval が毎秒 message.edit するときに
    // 一緒に components (Stop/延長/⏱) を最新化するので、追加 API call なしで 1 秒粒度更新が成立する。
    // ここはストリーミングが止まったまま長引いた場合や、tool 連続呼び出しで edit が
    // 走らない隙間に残り時間が遅れないようにする補完。
    if (entry.intervalId) clearInterval(entry.intervalId);
    entry.intervalId = setInterval(() => {
      const info = getDiscordTimeoutInfoFor(agentRunner, p.channelId!);
      if (!info) {
        if (entry.intervalId) clearInterval(entry.intervalId);
        return;
      }
      refreshDiscordProcessingButtons(p.channelId!);
    }, 10_000);
  });
  runnerEmitter.on('timeout-extended', (payload: unknown) => {
    const p = payload as { channelId?: string };
    if (!p.channelId) return;
    refreshDiscordProcessingButtons(p.channelId);
  });
  runnerEmitter.on('timeout-cleared', (payload: unknown) => {
    const p = payload as { channelId?: string };
    if (!p.channelId) return;
    const entry = discordProcessingMessages.get(p.channelId);
    if (!entry) return;
    if (entry.intervalId) clearInterval(entry.intervalId);
    discordProcessingMessages.delete(p.channelId);
  });
}
