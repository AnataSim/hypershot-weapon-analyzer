"use client";

import { useState, useEffect, useRef } from "react";
import { loginWithAdminCode } from "@/lib/clientCrypto";

interface AdminCodeModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export function AdminCodeModal({ open, onClose, onSuccess }: AdminCodeModalProps) {
  const [code, setCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setCode("");
    setErrorMsg("");
    setShowCode(false);
    setBusy(false);
    const t = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const cleanCode = code.replace(/[^A-Za-z0-9]/g, "").slice(0, 16);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMsg("");

    if (cleanCode.length !== 16) {
      setErrorMsg("Enter all 16 alphanumeric characters.");
      return;
    }

    setBusy(true);
    try {
      const res = await loginWithAdminCode(cleanCode);
      if (!res.isAdmin) {
        setErrorMsg(res.error || "Invalid cryptographic code.");
        return;
      }
      onSuccess();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal-box" style={{ maxWidth: 460 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ fontSize: "1.08rem" }}>Admin Cryptographic Access</h2>
          <button type="button" onClick={onClose} disabled={busy}>Close</button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {errorMsg && <div className="alert-box alert-err">{errorMsg}</div>}

          <div className="field-group">
            <div className="admin-code-meta">
              <label htmlFor="admin-crypto-code">16-Character Access Code</label>
              <span className="font-mono muted">{cleanCode.length}/16</span>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                ref={inputRef}
                id="admin-crypto-code"
                type={showCode ? "text" : "password"}
                className="admin-code-input"
                autoComplete="off"
                spellCheck={false}
                maxLength={16}
                placeholder="16 alphanumeric chars"
                value={cleanCode}
                onChange={(e) => setCode(e.target.value)}
                disabled={busy}
              />
              <button
                type="button"
                className="ghost"
                onClick={() => setShowCode((s) => !s)}
                disabled={busy}
                style={{ whiteSpace: "nowrap" }}
              >
                {showCode ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          <div className="admin-sec-badge">
            <span>One-Time Code · ECDH P-256 + AES-256-GCM + HMAC-SHA256</span>
            <p className="muted" style={{ margin: 0, fontSize: "0.75rem" }}>
              Each 16-character code is single-use and expires immediately once redeemed. Your unlocked Admin session persists by default via an encrypted HttpOnly cookie until you sign out.
            </p>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="primary" disabled={busy || cleanCode.length !== 16}>
              {busy ? "Verifying..." : "Unlock Admin Mode"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
