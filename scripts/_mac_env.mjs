/* 맥 전용 보조 스크립트 공용: 볼트(~/.config/secrets/keys.env)에서 키를 읽는다. 값은 절대 출력하지 않는다. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

export function loadVault() {
  const out = {};
  try {
    for (const line of readFileSync(homedir() + "/.config/secrets/keys.env", "utf8").split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch { /* 볼트 없음 */ }
  return out;
}

export const kstNow = () => new Date().toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16);
