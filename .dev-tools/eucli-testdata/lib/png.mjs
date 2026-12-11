// 程序内生成合法最小 PNG：仅依赖 node:zlib，不携带任何静态二进制样本。
// 输出为 8 位 RGBA 真彩色 PNG，含正确 CRC，可被浏览器与 backend-rs 图片服务直接解码。
import zlib from 'node:zlib'
import { MANAGED_IMAGE_PREFIX, MANAGED_IMAGE_SUFFIX, IMAGES_DIR } from './constants.mjs'
import { sha256Hex } from './deterministic.mjs'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CRC_TABLE = buildCrcTable()

function buildCrcTable() {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
}

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function createChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBytes, data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

/**
 * 构造 RGBA PNG。
 * @param {object} options
 * @param {number} options.width
 * @param {number} options.height
 * @param {(x: number, y: number) => [number, number, number, number]} options.pixel
 */
function createRgbaPng({ width, height, pixel }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`PNG 尺寸非法：${width}x${height}`)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 位深
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0 // 压缩
  ihdr[11] = 0 // 过滤
  ihdr[12] = 0 // 非隔行

  const rowBytes = width * 4
  const raw = Buffer.alloc((rowBytes + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (rowBytes + 1)
    raw[rowStart] = 0 // 过滤器类型 None
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y)
      const offset = rowStart + 1 + x * 4
      raw[offset] = r & 0xff
      raw[offset + 1] = g & 0xff
      raw[offset + 2] = b & 0xff
      raw[offset + 3] = a & 0xff
    }
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    createChunk('IHDR', ihdr),
    createChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    createChunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * 按变体生成确定性的示例图：不同变体在色相与纹理上可区分，便于目检。
 * @param {string} variant 变体标识
 * @param {{ width?: number, height?: number }} [options]
 */
export function createSamplePng(variant, { width = 24, height = 16 } = {}) {
  const seed = Array.from(Buffer.from(String(variant), 'utf8')).reduce(
    (acc, byte) => (Math.imul(acc, 31) + byte) >>> 0,
    0x9e3779b9,
  )
  return createRgbaPng({
    width,
    height,
    pixel(x, y) {
      const wave = (x * 17 + y * 31 + (seed & 0xff)) & 0xff
      const stripe = (x + y) % 6 === 0 ? 48 : 0
      const r = (seed & 0xff) ^ wave
      const g = ((seed >>> 8) & 0xff) ^ ((wave + stripe) & 0xff)
      const b = ((seed >>> 16) & 0xff) ^ ((255 - wave + stripe) & 0xff)
      return [r, g, b, 255]
    },
  })
}

/**
 * 把 PNG 登记为托管图片文件：文件名与引用严格遵循 backend-rs 的托管图片契约。
 * @returns {{ fileName: string, relativePath: string, reference: string, bytes: Buffer }}
 */
export function managedImageAsset(pngBytes) {
  const hash = sha256Hex(pngBytes)
  const fileName = `${MANAGED_IMAGE_PREFIX}${hash}${MANAGED_IMAGE_SUFFIX}`
  return {
    fileName,
    relativePath: `${IMAGES_DIR}/${fileName}`,
    reference: `img:${hash}`,
    bytes: pngBytes,
  }
}

/** 校验字节是否具备 PNG 签名与基本块结构，供测试与验证工具复用。 */
export function isPngBuffer(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33) return false
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false
  const ihdrLength = bytes.readUInt32BE(8)
  if (ihdrLength !== 13 || bytes.subarray(12, 16).toString('ascii') !== 'IHDR') return false
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (width <= 0 || height <= 0) return false
  return bytes.subarray(bytes.length - 8, bytes.length - 4).toString('ascii') === 'IEND'
}
