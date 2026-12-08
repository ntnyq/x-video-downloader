import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'
import type { ClassValue } from 'clsx'

/**
 * Combines conditional classes and resolves conflicting Tailwind utilities.
 *
 * @param inputs - Class strings and conditional class values from the caller.
 * @returns A class string with conflicting Tailwind utilities merged.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
