import { expect, test } from 'vitest'
import { THEME_PRESETS } from '../../constants/theme'
import {
  getThemeForeground,
  getThemeStyle,
  normalizeTheme,
  parseThemeColor,
} from '../../utils/ui/theme'

test('provides twelve distinct palettes and keeps Grok adaptive by default', () => {
  expect(THEME_PRESETS.length).toBe(12)
  expect(new Set(THEME_PRESETS.map(preset => preset.color)).size).toBe(12)

  for (const preset of THEME_PRESETS) {
    expect(normalizeTheme(preset.id)).toBe(preset.id)
    expect(parseThemeColor(preset.color)).toBe(preset.color)
  }

  for (const value of [undefined, null, {}, 'missing', 42]) {
    expect(normalizeTheme(value)).toBe('grok')
    expect(getThemeStyle(value)).toStrictEqual({})
  }
})

test('accepts RGB input in comma and space syntax and canonicalizes stored colors', () => {
  for (const input of [
    'rgb(29,155,240)',
    ' 29, 155, 240 ',
    'RGB(29 155 240)',
    '029,155,240',
  ]) {
    expect(parseThemeColor(input)).toBe('rgb(29, 155, 240)')
    expect(normalizeTheme(input)).toBe('rgb(29, 155, 240)')
  }

  expect(parseThemeColor('0, 0, 0')).toBe('rgb(0, 0, 0)')
  expect(parseThemeColor('255, 255, 255')).toBe('rgb(255, 255, 255)')
})

test('rejects invalid RGB channels, transparency and arbitrary CSS before persistence', () => {
  for (const input of [
    '',
    '256,0,0',
    '-1,0,0',
    '1.5,0,0',
    '1,2',
    '1,2,3,4',
    'rgb(1, 2, 3',
    'rgb(1, 2 3)',
    'rgba(1,2,3,0)',
    'rgb(1 2 3 / 50%)',
    '100%,0%,0%',
    'var(--color)',
    'rebeccapurple',
    'url(https://example.com)',
    '1,2,3);color:red',
  ]) {
    expect(parseThemeColor(input), `Color: ${input}`).toBeUndefined()
    expect(normalizeTheme(input), `Theme: ${input}`).toBe('grok')
  }
})

test('chooses readable button text for bright and dark custom colors', () => {
  for (const color of [
    '255,255,255',
    '255,255,0',
    '29,155,240',
    '132,204,22',
  ]) {
    expect(getThemeForeground(color)).toBe('#000000')
  }

  for (const color of ['0,0,0', '15,20,25', '79,70,229', '147,51,234']) {
    expect(getThemeForeground(color)).toBe('#ffffff')
  }

  expect(getThemeStyle('blue')).toStrictEqual(getThemeStyle('29,155,240'))
})
