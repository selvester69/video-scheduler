import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { config } from "../config.js";

const PREFIX = "vault:v1:";
const SENSITIVE_FIELD = /token|secret/i;

function encryptionKey() {
  const value = config.tokenEncryptionKey;
  if (!value) {
    throw new Error("TOKEN_ENCRYPTION_KEY is required to store provider credentials");
  }
  if (!/^[\da-f]{64}$/i.test(value)) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters");
  }
  return Buffer.from(value, "hex");
}

export function isVaultValue(value) {
  return typeof value === "string" && value.startsWith(PREFIX);
}

export function tokenVaultStatus() {
  try {
    encryptionKey();
    return { status: "ready" };
  } catch (error) {
    return { status: "unavailable", reason: error.message };
  }
}

export function encryptCredential(value) {
  if (value == null || value === "" || isVaultValue(value)) return value;
  const key = encryptionKey();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return `${PREFIX}${nonce.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptCredential(value) {
  if (!isVaultValue(value)) return value;
  try {
    const [nonceText, tagText, ciphertextText] = value.slice(PREFIX.length).split(":");
    if (!nonceText || !tagText || !ciphertextText) throw new Error("invalid encrypted value");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(nonceText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextText, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("Unable to decrypt a stored credential; verify TOKEN_ENCRYPTION_KEY");
  }
}

export function encryptCredentialParams(params) {
  if (!params || Array.isArray(params) || typeof params !== "object") return params;
  return Object.fromEntries(Object.entries(params).map(([name, value]) => [
    name,
    SENSITIVE_FIELD.test(name) && typeof value === "string" && value !== ""
      ? encryptCredential(value)
      : value,
  ]));
}

export function decryptCredentialRow(row) {
  if (Array.isArray(row)) return row.map(decryptCredentialRow);
  if (!row || typeof row !== "object") return row;
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [
    name,
    SENSITIVE_FIELD.test(name) && typeof value === "string" && isVaultValue(value)
      ? decryptCredential(value)
      : value,
  ]));
}
