export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message?: string) {
    super(message || code)
    this.status = status
    this.code = code
  }
}

async function call(method: string, path: string): Promise<Response> {
  const r = await fetch(path, { method, credentials: "same-origin", headers: method === "GET" ? {} : { "X-Pass": "1" } })
  if (!r.ok) {
    let code = "error"
    let msg = r.statusText
    try {
      const j = await r.json()
      code = j.error ?? code
      msg = j.message ?? msg
    } catch {
      /* not json */
    }
    throw new ApiError(r.status, code, msg)
  }
  return r
}

export type Session = { id: string; kind: "web" | "app"; name: string; created: number; seen: number; current: boolean }
export type Me = {
  account: string
  emails: string[]
  rev: number
  size: number
  quota: number | null
  store: "pass" | "drive"
  devh: string | null
  sessions: Session[]
}

export const api = {
  me: async (): Promise<Me> => (await call("GET", "/api/me")).json(),
  vault: async (): Promise<ArrayBuffer> => (await call("GET", "/api/vault?since=0")).arrayBuffer(),
  logout: () => call("POST", "/auth/logout"),
  removeEmail: (e: string) => call("DELETE", `/api/emails/${encodeURIComponent(e)}`),
  revoke: (id: string) => call("DELETE", `/api/sessions/${encodeURIComponent(id)}`),
  resetVault: () => call("DELETE", "/api/vault"),
  deleteAccount: () => call("DELETE", "/api/account"),
}
