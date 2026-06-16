/**
 * AIエージェントに渡す環境変数のホワイトリスト
 * ここに記載された変数のみ CLI/exec プロセスに渡される
 * シークレット（Discord/Slack トークン・他サービスの API キー等）は絶対に追加しないこと。
 * 例外: エージェント CLI 自身の認証トークン（CLAUDE_CODE_OAUTH_TOKEN / ANTHROPIC_API_KEY）は、
 * ヘッドレス常駐（launchd/systemd）で login Keychain にアクセスできず認証できないため、
 * エージェントが動作するのに必須なので通す。
 */
export const ALLOWED_ENV_KEYS = [
  // シェル基本環境
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TZ',
  // Node.js
  'NODE_ENV',
  'NODE_PATH',
  // xangi動作用
  'WORKSPACE_PATH',
  'AGENT_BACKEND',
  'AGENT_MODEL',
  'SKIP_PERMISSIONS',
  'DATA_DIR',
  'XANGI_TOOL_SERVER',
  'XANGI_CHANNEL_ID',
  // エージェント CLI 自身の認証（ヘッドレス常駐で Keychain 不可のため env 経由で渡す）
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
];

/**
 * ホワイトリスト方式で安全な環境変数のみ返す
 */
export function getSafeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ALLOWED_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }

  // xangi-cmd (bin/) をPATHに追加
  if (env.PATH && XANGI_BIN_DIR) {
    env.PATH = `${XANGI_BIN_DIR}:${env.PATH}`;
  }

  return env;
}

// xangiのbin/ディレクトリを起動時に解決
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
const XANGI_BIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin');
