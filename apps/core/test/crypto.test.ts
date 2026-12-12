import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptSecret, encryptSecret } from "../src/security/crypto";

describe("API Key 加密", () => {
  it("加解密往返，密文不含明文", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-crypto-"));
    const keyPath = join(dir, "secret.key");
    try {
      const blob = encryptSecret("sk-secret-123", keyPath);
      expect(blob).not.toContain("sk-secret-123");
      expect(decryptSecret(blob, keyPath)).toBe("sk-secret-123");
      // 主密钥文件已生成
      expect(readFileSync(keyPath, "utf8").length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
