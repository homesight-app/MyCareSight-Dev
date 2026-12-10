import 'server-only'
import { SESSION_IDLE_SECONDS } from './session-policy'

/** Runtime App Service setting; no browser policy override or database read. */
export function configuredSessionIdleSeconds(): number {
  const value = process.env.SESSION_IDLE_TIMEOUT_MINUTES
  if (value === undefined) return SESSION_IDLE_SECONDS
  if (!/^\d{1,3}$/.test(value)) throw new Error('Invalid session idle timeout configuration.')
  const minutes = Number(value)
  // Preserve room for the five-minute warning and the existing eight-hour cap.
  if (minutes < 10 || minutes > 480) throw new Error('Invalid session idle timeout configuration.')
  return minutes * 60
}
