import fc from 'fast-check'

// 属性测试统一入口：默认固定种子保证失败可复现，环境变量可切入深度探索。
export const DEFAULT_PROPERTY_SEED = 20261211
export const DEFAULT_PROPERTY_NUM_RUNS = 200

type AssertOptions = Parameters<typeof fc.assert>[1]

function readInteger(raw: string | undefined, fallback: number, min: number): number {
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value >= min ? value : fallback
}

export function propertySeed(env: NodeJS.ProcessEnv = process.env): number {
  return readInteger(env.PROPERTY_SEED, DEFAULT_PROPERTY_SEED, 0)
}

export function propertyNumRuns(env: NodeJS.ProcessEnv = process.env): number {
  return readInteger(env.PROPERTY_NUM_RUNS, DEFAULT_PROPERTY_NUM_RUNS, 1)
}

export function propertyOptions(overrides: AssertOptions = {}): AssertOptions {
  return { seed: propertySeed(), numRuns: propertyNumRuns(), ...overrides }
}

export function assertProperty(
  property: Parameters<typeof fc.assert>[0],
  overrides: AssertOptions = {},
): void {
  fc.assert(property, propertyOptions(overrides))
}
