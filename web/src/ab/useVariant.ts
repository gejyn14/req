import { useSignedIn } from '../auth/AuthContext'
import type { Variant } from './variant'

/** The signed-in user's variant; A when signed out or before /me answers. */
export function useVariant(): Variant {
  return useSignedIn()?.uiVariant === 'B' ? 'B' : 'A'
}
