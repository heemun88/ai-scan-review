import { pino } from "pino";

export function logger(role: "api" | "worker", level = "info") {
  return pino({ level, base: { role } });
}
