import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'

// 确定性 ZIP 打包（零外部依赖，只支持普通 ZIP：不处理分卷与 Zip64）。
// 文件按相对路径排序、时间戳取文件 mtime，同一输入目录永远产出同一份压缩包。
const ZIP_END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50
const ZIP_CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50
const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034b50
const ZIP_UTF8_FLAG = 0x0800
const ZIP_METHOD_DEFLATE = 8
const ZIP_ENTRY_VERSION = 20
const ZIP_MAX_ENTRY_COUNT = 0xffff

const CRC32_TABLE = buildCrc32Table()

function buildCrc32Table() {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
}

function crc32(buffer) {
  let checksum = 0xffffffff
  for (const byte of buffer) {
    checksum = CRC32_TABLE[(checksum ^ byte) & 0xff] ^ (checksum >>> 8)
  }
  return (checksum ^ 0xffffffff) >>> 0
}

function collectFiles(sourceDir) {
  const files = []
  const walk = (currentDir, prefix) => {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )
    for (const entry of entries) {
      const absolute = path.join(currentDir, entry.name)
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        walk(absolute, relative)
      } else if (entry.isFile()) {
        files.push({ absolute, relative, modified: statSync(absolute).mtime })
      }
    }
  }
  walk(sourceDir, '')
  return files
}

function toDosDateTime(date) {
  const year = Math.max(date.getFullYear(), 1980)
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (Math.floor(date.getSeconds() / 2) & 0x1f)
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, date: day }
}

function buildLocalHeader({ flags, time, date, checksum, compressedSize, size, nameLength }) {
  const header = Buffer.alloc(30)
  header.writeUInt32LE(ZIP_LOCAL_HEADER_SIGNATURE, 0)
  header.writeUInt16LE(ZIP_ENTRY_VERSION, 4)
  header.writeUInt16LE(flags, 6)
  header.writeUInt16LE(ZIP_METHOD_DEFLATE, 8)
  header.writeUInt16LE(time, 10)
  header.writeUInt16LE(date, 12)
  header.writeUInt32LE(checksum, 14)
  header.writeUInt32LE(compressedSize, 18)
  header.writeUInt32LE(size, 22)
  header.writeUInt16LE(nameLength, 26)
  header.writeUInt16LE(0, 28)
  return header
}

function buildCentralHeader({ flags, time, date, checksum, compressedSize, size, nameLength, offset }) {
  const header = Buffer.alloc(46)
  header.writeUInt32LE(ZIP_CENTRAL_DIRECTORY_SIGNATURE, 0)
  header.writeUInt16LE(ZIP_ENTRY_VERSION, 4)
  header.writeUInt16LE(ZIP_ENTRY_VERSION, 6)
  header.writeUInt16LE(flags, 8)
  header.writeUInt16LE(ZIP_METHOD_DEFLATE, 10)
  header.writeUInt16LE(time, 12)
  header.writeUInt16LE(date, 14)
  header.writeUInt32LE(checksum, 16)
  header.writeUInt32LE(compressedSize, 20)
  header.writeUInt32LE(size, 24)
  header.writeUInt16LE(nameLength, 28)
  header.writeUInt16LE(0, 30)
  header.writeUInt16LE(0, 32)
  header.writeUInt16LE(0, 34)
  header.writeUInt16LE(0, 36)
  header.writeUInt32LE(0, 38)
  header.writeUInt32LE(offset, 42)
  return header
}

function buildEndOfCentralDirectory({ entryCount, centralSize, centralOffset }) {
  const end = Buffer.alloc(22)
  end.writeUInt32LE(ZIP_END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entryCount, 8)
  end.writeUInt16LE(entryCount, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(centralOffset, 16)
  end.writeUInt16LE(0, 20)
  return end
}

export function packZipDirectory(sourceDir, targetPath) {
  const files = collectFiles(sourceDir)
  if (files.length > ZIP_MAX_ENTRY_COUNT) {
    throw new Error('商店包文件数量超出普通 ZIP 上限')
  }
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.relative, 'utf8')
    const data = readFileSync(file.absolute)
    const compressed = deflateRawSync(data)
    const stamps = toDosDateTime(file.modified)
    const entry = {
      flags: /[^\x00-\x7f]/.test(file.relative) ? ZIP_UTF8_FLAG : 0,
      time: stamps.time,
      date: stamps.date,
      checksum: crc32(data),
      compressedSize: compressed.length,
      size: data.length,
      nameLength: name.length,
    }

    localParts.push(buildLocalHeader(entry), name, compressed)
    centralParts.push(buildCentralHeader({ ...entry, offset }), name)
    offset += 30 + name.length + compressed.length
  }
  const centralDirectory = Buffer.concat(centralParts)
  const end = buildEndOfCentralDirectory({
    entryCount: files.length,
    centralSize: centralDirectory.length,
    centralOffset: offset,
  })
  try {
    writeFileSync(targetPath, Buffer.concat([...localParts, centralDirectory, end]))
  } catch (error) {
    throw new Error(`创建商店包失败：${error.message}`)
  }
}
