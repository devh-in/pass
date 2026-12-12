// Pass for teams lives with the shared engine code (extension/lib/teams.ts); bound to this site's engine.
import { bindEngine } from "@core/teams"
import { engine } from "./engine"

bindEngine(engine)
export * from "@core/teams"
