import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const COORDINATE_MAX = 255
export const SEED_MAX = 0xFFFFFFFF

function checkNumber(name, value, minimum, maximum, whole = false) {
  if (!Number.isFinite(value) || value < minimum || value > maximum || (whole && !Number.isInteger(value))) {
    throw new Error(`${name} must be ${whole ? 'an integer' : 'a number'} from ${minimum} to ${maximum}`)
  }
}

export function validateConfig(config) {
  checkNumber('drawingCount', config.drawingCount, 1, Number.MAX_SAFE_INTEGER, true)
  checkNumber('workers', config.workers, 1, 4, true)
  checkNumber('temperature', config.temperature, 0, 1)
  checkNumber('guidance', config.guidance, 1, 4)
  checkNumber('simplifyTolerance', config.simplifyTolerance, 0, COORDINATE_MAX)
  if (config.ink !== null) checkNumber('ink', config.ink, 0.5, 49.5)
  if (config.seed !== null) checkNumber('seed', config.seed, 0, SEED_MAX, true)
  for (const name of ['wordSource', 'source']) {
    if (typeof config[name] !== 'string' || !config[name].trim()) throw new Error(`${name} must be a non-empty string`)
  }

  if (Array.isArray(config.strokes)) {
    if (!config.strokes.length) throw new Error('strokes must contain at least one weighted option')
    let total = 0
    for (const { target, weight } of config.strokes) {
      if (target !== null) checkNumber('strokes target', target, 1, 99, true)
      if (!Number.isFinite(weight) || weight <= 0) throw new Error('strokes weight must be positive')
      total += weight
    }
    if (!Number.isFinite(total)) throw new Error('total strokes weight must be finite')
  } else if (config.strokes !== null) {
    checkNumber('strokes', config.strokes, 1, 99, true)
  }
}

async function readWords(file) {
  const rows = JSON.parse(await readFile(file, 'utf8'))
  if (!Array.isArray(rows)) throw new Error(`${file} must contain an array of words or drawing entries`)
  return rows.map((row, index) => {
    const word = typeof row === 'string' ? row : row?.word
    if (typeof word !== 'string' || !word.trim()) throw new Error(`Invalid word in ${file} at index ${index}`)
    return word.trim()
  })
}

export async function loadWordPool(source) {
  const files = (await stat(source)).isDirectory()
    ? (await readdir(source, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => join(source, entry.name))
    : [source]
  const words = [...new Set((await Promise.all(files.map(readWords))).flat())].sort()
  if (!words.length) throw new Error(`No words found in ${source}`)
  return words
}

function shuffle(items, random) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}

function selectWords(words, count, random) {
  const selection = []
  while (selection.length < count) {
    selection.push(...shuffle([...words], random).slice(0, count - selection.length))
  }
  return shuffle(selection, random)
}

function selectStrokeTargets(strokes, count, random) {
  if (!Array.isArray(strokes)) return Array(count).fill(strokes)

  const totalWeight = strokes.reduce((total, { weight }) => total + weight, 0)
  const quotas = strokes.map(({ target, weight }) => {
    const exact = (weight / totalWeight) * count
    return { target, count: Math.floor(exact), remainder: exact % 1 }
  })
  const unassigned = count - quotas.reduce((total, quota) => total + quota.count, 0)
  const byRemainder = [...quotas].sort((a, b) => b.remainder - a.remainder)
  for (let i = 0; i < unassigned; i++) byRemainder[i].count++
  return shuffle(quotas.flatMap((quota) => Array(quota.count).fill(quota.target)), random)
}

export function planDrawings(words, count, strokes, random) {
  const targets = selectStrokeTargets(strokes, count, random)
  return selectWords(words, count, random).map((word, index) => ({
    word,
    index,
    target: targets[index],
    seed: Math.floor(random() * (SEED_MAX + 1)),
  }))
}

export function datasetRow(word, drawing, generatedAt, index) {
  return {
    word,
    countrycode: '',
    timestamp: generatedAt.toISOString().replace('T', ' ').replace('Z', '000 UTC'),
    recognized: false,
    key_id: String(BigInt(generatedAt.getTime()) * (1n << 32n) + BigInt(index)),
    drawing,
  }
}

export function validateDataset(rows, count) {
  if (rows.length !== count) throw new Error(`Expected ${count} drawings, got ${rows.length}`)
  for (let index = 0; index < count; index++) {
    const row = rows[index]
    if (!row?.word || !Array.isArray(row.drawing) || !row.drawing.length || !row.drawing.every(validStroke)) {
      throw new Error(`Invalid drawing at index ${index}`)
    }
  }
}

function validStroke(stroke) {
  if (!Array.isArray(stroke) || stroke.length !== 2) return false
  const [xs, ys] = stroke
  return Array.isArray(xs) && Array.isArray(ys) && xs.length > 0 && xs.length === ys.length &&
    xs.every(validCoordinate) && ys.every(validCoordinate)
}

function validCoordinate(value) {
  return Number.isInteger(value) && value >= 0 && value <= COORDINATE_MAX
}

export async function writeDataset(output, rows) {
  const destination = dirname(output)
  await mkdir(destination, { recursive: true })
  const temporaryDirectory = await mkdtemp(join(destination, '.pengpt-'))
  const temporaryFile = join(temporaryDirectory, 'dataset.json')
  try {
    const json = `[\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]\n`
    await writeFile(temporaryFile, json)
    await rename(temporaryFile, output)
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
}
