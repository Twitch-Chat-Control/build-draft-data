import { readFile } from 'node:fs/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { COORDINATE_MAX } from './dataset.mjs'
import { Pen, Words, accelerate, mulberry, spans, unpackModelParts } from './vendor/pengpt.mjs'

const MAX_EMPTY_DRAWING_ATTEMPTS = 3

async function loadModel(path) {
  const [sketch, encoder] = await unpackModelParts(await readFile(path), ['sketch', 'words'])
  const pen = await accelerate(new Pen(sketch))
  const words = await accelerate(new Words(encoder))
  const textVectors = new Map()
  pen.encoder = (word) => {
    if (!textVectors.has(word)) textVectors.set(word, words.encode(word))
    return textVectors.get(word)
  }
  return pen
}

function simplifyStroke(xs, ys, tolerance) {
  if (!tolerance || xs.length <= 2) return [xs, ys]
  const keep = new Set([0, xs.length - 1])
  const segments = [[0, xs.length - 1]]
  while (segments.length) {
    const [first, last] = segments.pop()
    const dx = xs[last] - xs[first]
    const dy = ys[last] - ys[first]
    const lengthSquared = dx * dx + dy * dy
    let farthest = first
    let maxDistanceSquared = tolerance * tolerance
    for (let i = first + 1; i < last; i++) {
      const x = xs[i] - xs[first]
      const y = ys[i] - ys[first]
      const projection = lengthSquared ? Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared)) : 0
      const distanceSquared = (x - projection * dx) ** 2 + (y - projection * dy) ** 2
      if (distanceSquared > maxDistanceSquared) {
        maxDistanceSquared = distanceSquared
        farthest = i
      }
    }
    if (farthest !== first) {
      keep.add(farthest)
      segments.push([first, farthest], [farthest, last])
    }
  }
  const indices = [...keep].sort((a, b) => a - b)
  return [indices.map((i) => xs[i]), indices.map((i) => ys[i])]
}

function toTavernDrawing(points, tolerance) {
  const strokes = spans(points)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [from, to] of strokes) {
    for (let i = from; i < to; i++) {
      const x = points[3 * i], y = points[3 * i + 1]
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  const size = Math.max(maxX - minX, maxY - minY)
  if (!Number.isFinite(size) || size <= 0) return null

  const scale = COORDINATE_MAX / size
  return strokes.map(([from, to]) => {
    const xs = [], ys = []
    for (let i = from; i < to; i++) {
      const x = Math.round((points[3 * i] - minX) * scale)
      const y = Math.round((points[3 * i + 1] - minY) * scale)
      if (x === xs.at(-1) && y === ys.at(-1)) continue
      xs.push(x)
      ys.push(y)
    }
    return simplifyStroke(xs, ys, tolerance)
  })
}

function draw(pen, task, options, seed) {
  const tokens = []
  for (const token of pen.raw(task.word, options.source, [], options.temperature, null,
    mulberry(seed), options.guidance, options.ink, task.target)) {
    if (token < pen.PAD) tokens.push(token)
  }
  return toTavernDrawing(pen.decode(tokens), options.simplifyTolerance)
}

const { modelPath, tasks, options } = workerData
const loadStarted = performance.now()
const pen = await loadModel(modelPath)
if (!pen.writers.includes(options.source)) throw new Error(`Unknown PenGPT style ${JSON.stringify(options.source)}`)
parentPort.postMessage({ type: 'ready', elapsedMs: performance.now() - loadStarted })

for (const task of tasks) {
  const started = performance.now()
  let drawing
  let attempt = 0
  while (!drawing && attempt < MAX_EMPTY_DRAWING_ATTEMPTS) {
    drawing = draw(pen, task, options, (task.seed + attempt) >>> 0)
    attempt++
  }
  if (!drawing) throw new Error(`PenGPT produced an empty drawing for ${JSON.stringify(task.word)} after ${attempt} attempts`)

  parentPort.postMessage({ type: 'result', index: task.index, drawing, attempt, elapsedMs: performance.now() - started })
}
