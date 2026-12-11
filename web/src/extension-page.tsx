import * as React from "react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Brand } from "@/App"

type Info = {
  version: string
  published: string
  notes: string
  chrome_zip: string | null
  crx: string | null
  xpi: string | null
  amo: string
}

type Kind = "firefox" | "chromium" | "other"

function detect(): Kind {
  const ua = navigator.userAgent
  if (/Firefox\//.test(ua)) return "firefox"
  if (/Chrome\/|Chromium\//.test(ua)) return "chromium"
  return "other"
}

/** pass.devh.in/extension: install the browser extension, picked for the browser this page is open in. */
export function ExtensionPage() {
  const [info, setInfo] = React.useState<Info | null>(null)
  const [err, setErr] = React.useState(false)
  const [kind, setKind] = React.useState<Kind>(detect)
  React.useEffect(() => {
    document.title = "devh Pass for your browser"
    fetch("/api/extension")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setInfo, () => setErr(true))
  }, [])

  return (
    <div className="grid min-h-dvh place-items-center p-6">
      <div className="w-full max-w-md space-y-6">
        <a href="/">
          <Brand className="text-xl" />
        </a>
        <div className="space-y-2">
          <h1 className="font-heading text-2xl font-semibold">devh Pass in your browser</h1>
          <p className="text-sm text-muted-foreground">
            Fills logins, 2FA codes, cards and passkeys where you type, from the same vault as SexyWallet and this site.
            {info && (
              <>
                {" "}
                Version {info.version}
                {info.published && `, ${new Date(info.published).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`} ·{" "}
                <a className="underline hover:text-foreground" href={info.notes} target="_blank" rel="noreferrer">
                  what's new
                </a>
              </>
            )}
          </p>
        </div>

        <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
          {(
            [
              ["firefox", "Firefox"],
              ["chromium", "Chrome, Brave, Vivaldi…"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`flex-1 rounded-md px-3 py-1.5 transition-colors ${kind === k ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
        </div>

        {err ? (
          <p className="text-sm text-destructive">
            Couldn't load the latest release.{" "}
            <a className="underline" href="https://github.com/devh-in/pass/releases">
              Get it from GitHub
            </a>
            .
          </p>
        ) : !info ? (
          <div className="grid place-items-center py-6">
            <Spinner />
          </div>
        ) : kind === "firefox" ? (
          <div className="space-y-4">
            {info.xpi ? (
              <Button asChild className="h-11 w-full">
                <a href={info.xpi}>Add to Firefox</a>
              </Button>
            ) : (
              <Button asChild className="h-11 w-full">
                <a href={info.amo}>Get it on Firefox Add-ons</a>
              </Button>
            )}
            <p className="text-sm text-muted-foreground">
              Signed by Mozilla and updates itself. Firefox asks to allow pass.devh.in to install it the first time.
              {info.xpi && (
                <>
                  {" "}
                  Prefer the store?{" "}
                  <a className="underline hover:text-foreground" href={info.amo}>
                    Firefox Add-ons
                  </a>
                  .
                </>
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {info.chrome_zip && (
              <Button asChild className="h-11 w-full">
                <a href={info.chrome_zip}>Download for Chrome</a>
              </Button>
            )}
            <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
              <li>Unzip it into a folder you keep, such as <code className="text-foreground">~/devh-pass</code>.</li>
              <li>
                Open <code className="text-foreground">chrome://extensions</code> and turn on <span className="text-foreground">Developer mode</span>.
              </li>
              <li>
                Choose <span className="text-foreground">Load unpacked</span> and pick that folder.
              </li>
            </ol>
            <p className="text-sm text-muted-foreground">
              The extension tells you when a new version is out: unzip it over the same folder and press reload on{" "}
              <code className="text-foreground">chrome://extensions</code>. Your vault stays.
              {info.crx && (
                <>
                  {" "}
                  For managed installs there's a{" "}
                  <a className="underline hover:text-foreground" href={info.crx}>
                    signed .crx
                  </a>{" "}
                  (ID cjdlbdjdnbkamgdcikiedkgiincmefnj).
                </>
              )}
            </p>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          Open source:{" "}
          <a className="underline hover:text-foreground" href="https://github.com/devh-in/pass/tree/main/extension">
            github.com/devh-in/pass
          </a>
        </p>
      </div>
    </div>
  )
}
