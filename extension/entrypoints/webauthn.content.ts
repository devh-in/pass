// In the page's own world: answers navigator.credentials.create/get with devh Pass passkeys when the person
// wants that, and hands everything else (security keys, no vault, "use another device") to the browser.
export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  runAt: "document_start",
  world: "MAIN",
  main() {
    const C = navigator.credentials as CredentialsContainer | undefined
    if (!C || typeof PublicKeyCredential === "undefined" || (window as unknown as { __devhPass?: boolean }).__devhPass) return
    ;(window as unknown as { __devhPass?: boolean }).__devhPass = true
    const nativeCreate = C.create.bind(C)
    const nativeGet = C.get.bind(C)

    const toU8 = (b: BufferSource) => (b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
    const b64u = (b: BufferSource) => {
      const u = toU8(b)
      let s = ""
      for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i])
      return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    }
    const buf = (s: string): ArrayBuffer => {
      const t = s.replace(/-/g, "+").replace(/_/g, "/")
      const bin = atob(t + "===".slice((t.length + 3) % 4))
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
      return out.buffer
    }

    let n = 0
    const waits = new Map<string, (r: Res) => void>()
    type Res = { fallback?: boolean; error?: string; result?: Record<string, unknown> }
    window.addEventListener("message", (e) => {
      if (e.source !== window) return
      const d = e.data as ({ __devhPass?: string; id?: string } & Res) | null
      if (d?.__devhPass !== "res" || !d.id) return
      const w = waits.get(d.id)
      if (w) {
        waits.delete(d.id)
        w(d)
      }
    })

    function ask(type: "create" | "get", options: unknown, conditional: boolean, signal?: AbortSignal | null): Promise<Res> {
      const id = `${Date.now().toString(36)}.${++n}.${Math.random().toString(36).slice(2)}`
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
        waits.set(id, resolve)
        signal?.addEventListener("abort", () => {
          if (!waits.has(id)) return
          waits.delete(id)
          window.postMessage({ __devhPass: "abort", id }, location.origin === "null" ? "*" : location.origin)
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
        })
        window.postMessage({ __devhPass: "req", id, type, options, conditional }, location.origin === "null" ? "*" : location.origin)
      })
    }

    const own = (o: object, props: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(props)) Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true })
      return o
    }

    function attestation(r: Record<string, string | number | string[]>): PublicKeyCredential {
      const response = own(Object.create(AuthenticatorAttestationResponse.prototype), {
        clientDataJSON: buf(r.clientDataJSON as string),
        attestationObject: buf(r.attestationObject as string),
        getAuthenticatorData: () => buf(r.authenticatorData as string),
        getPublicKey: () => buf(r.publicKey as string),
        getPublicKeyAlgorithm: () => r.publicKeyAlgorithm,
        getTransports: () => r.transports,
      })
      const json = {
        id: r.id,
        rawId: r.id,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: r.clientDataJSON,
          attestationObject: r.attestationObject,
          authenticatorData: r.authenticatorData,
          publicKey: r.publicKey,
          publicKeyAlgorithm: r.publicKeyAlgorithm,
          transports: r.transports,
        },
        clientExtensionResults: { credProps: { rk: true } },
      }
      return own(Object.create(PublicKeyCredential.prototype), {
        id: r.id,
        rawId: buf(r.id as string),
        type: "public-key",
        authenticatorAttachment: "platform",
        response,
        getClientExtensionResults: () => ({ credProps: { rk: true } }),
        toJSON: () => json,
      }) as PublicKeyCredential
    }

    function assertion(r: Record<string, string>): PublicKeyCredential {
      const response = own(Object.create(AuthenticatorAssertionResponse.prototype), {
        clientDataJSON: buf(r.clientDataJSON),
        authenticatorData: buf(r.authenticatorData),
        signature: buf(r.signature),
        userHandle: r.userHandle ? buf(r.userHandle) : null,
      })
      const json = {
        id: r.id,
        rawId: r.id,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: { clientDataJSON: r.clientDataJSON, authenticatorData: r.authenticatorData, signature: r.signature, userHandle: r.userHandle || null },
        clientExtensionResults: {},
      }
      return own(Object.create(PublicKeyCredential.prototype), {
        id: r.id,
        rawId: buf(r.id),
        type: "public-key",
        authenticatorAttachment: "platform",
        response,
        getClientExtensionResults: () => ({}),
        toJSON: () => json,
      }) as PublicKeyCredential
    }

    C.create = async function (opts?: CredentialCreationOptions) {
      const pk = opts?.publicKey
      if (!pk) return nativeCreate(opts)
      let r: Res
      try {
        r = await ask(
          "create",
          {
            rp: { id: pk.rp.id, name: pk.rp.name },
            user: { id: b64u(pk.user.id), name: pk.user.name, displayName: pk.user.displayName },
            challenge: b64u(pk.challenge),
            pubKeyCredParams: pk.pubKeyCredParams?.map((p) => ({ type: p.type, alg: p.alg })),
            excludeCredentials: pk.excludeCredentials?.map((c) => ({ id: b64u(c.id) })),
            authenticatorSelection: pk.authenticatorSelection,
          },
          false,
          opts?.signal
        )
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") throw e
        return nativeCreate(opts)
      }
      if (r.fallback) return nativeCreate(opts)
      if (r.error) throw new DOMException(r.error === "InvalidStateError" ? "A passkey for this account is already saved" : "The operation either timed out or was not allowed.", r.error)
      return attestation(r.result as Record<string, string>)
    }

    C.get = async function (opts?: CredentialRequestOptions) {
      const pk = opts?.publicKey
      if (!pk) return nativeGet(opts)
      const conditional = opts?.mediation === "conditional"
      let r: Res
      try {
        r = await ask(
          "get",
          { rpId: pk.rpId, challenge: b64u(pk.challenge), allowCredentials: pk.allowCredentials?.map((c) => ({ id: b64u(c.id) })), userVerification: pk.userVerification },
          conditional,
          opts?.signal
        )
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") throw e
        return nativeGet(opts)
      }
      if (r.fallback) return nativeGet(opts)
      if (r.error) throw new DOMException("The operation either timed out or was not allowed.", r.error)
      return assertion(r.result as Record<string, string>)
    }

    // sites offer passkeys only when a platform authenticator is there: we are one
    const P = PublicKeyCredential as unknown as Record<string, unknown>
    P.isUserVerifyingPlatformAuthenticatorAvailable = async () => true
    P.isConditionalMediationAvailable = async () => true
  },
})
