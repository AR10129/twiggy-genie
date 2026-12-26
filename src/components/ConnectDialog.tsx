"use client";

import { useState } from "react";
import { api, errorText } from "./api";
import { Dialog } from "./Dialog";

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/mcp`;
  const config = JSON.stringify({ mcpServers: { twiggy: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

  async function create() {
    try {
      setToken((await api<{ token: string }>("/api/mcp-token", "POST")).token);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Dialog title="Order from any AI app" onClose={onClose}>
      <div className="stack">
        <p>Twiggy speaks MCP, so Cursor, Claude or MCP Inspector can order for you. Your diet and allergy rules still apply there.</p>
        <p>Server address: <code>{url}</code></p>
        {token ? (
          <>
            <pre>{config}</pre>
            <button className="primary" onClick={() => navigator.clipboard.writeText(config).then(() => setCopied(true))}>{copied ? "Copied" : "Copy configuration"}</button>
            <small>This works as your password for ordering and is shown only once. It expires in 60 days.</small>
          </>
        ) : (
          <button className="primary" onClick={create}>Create my access token</button>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
