// 本地密钥的加密/解密（用于 API Key 加密落盘）。
//
// 方案：AES-256-GCM，随机 IV；主密钥首次运行时自动生成并写入
// `~/.agent-platform/secret.key`（base64，权限尽量收紧）。config.toml 里只存
// 密文（`api_key_enc`），不存明文。
//
// 说明：这是"本机静态加密"——主密钥与密文都在本机，无法抵御能读取两者权限的
// 攻击者，但能避免 API Key 以明文出现在配置文件里。可传入自定义 keyPath 便于测试隔离。

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** 默认主密钥路径：`~/.agent-platform/secret.key`。 */
export const DEFAULT_KEY_PATH = "~/.agent-platform/secret.key";

function resolveHome(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/**
 * 读取主密钥；不存在则生成 32 字节随机密钥并落盘。
 *
 * @param keyPath 主密钥文件路径（支持 `~`），测试可传临时路径隔离。
 * @returns 32 字节 AES-256 密钥。
 */
export function getOrCreateSecretKey(keyPath: string = DEFAULT_KEY_PATH): Buffer {
  const resolved = resolveHome(keyPath);
  if (existsSync(resolved)) {
    return Buffer.from(readFileSync(resolved, "utf8").trim(), "base64");
  }
  mkdirSync(dirname(resolved), { recursive: true });
  const key = randomBytes(32);
  try {
    writeFileSync(resolved, key.toString("base64"), { encoding: "utf8", mode: 0o600 });
  } catch {
    writeFileSync(resolved, key.toString("base64"), "utf8");
  }
  return key;
}

/**
 * 加密明文。
 *
 * @param plain 待加密文本（如 API Key）。
 * @param keyPath 主密钥文件路径；不存在会自动生成。
 * @returns `base64(iv | tag | ciphertext)`。
 */
export function encryptSecret(plain: string, keyPath: string = DEFAULT_KEY_PATH): string {
  const key = getOrCreateSecretKey(keyPath);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

/**
 * 解密 `encryptSecret` 的产物。
 *
 * @param blob `base64(iv | tag | ciphertext)` 密文。
 * @param keyPath 主密钥文件路径。
 * @returns 原始明文。
 * @throws 主密钥不匹配或密文损坏（GCM 校验失败）时抛错。
 */
export function decryptSecret(blob: string, keyPath: string = DEFAULT_KEY_PATH): string {
  const key = getOrCreateSecretKey(keyPath);
  const buf = Buffer.from(blob, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
