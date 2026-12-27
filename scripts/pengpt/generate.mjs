import { randomBytes } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { Worker } from 'node:worker_threads'
import { datasetRow, loadWordPool, planDrawings, validateConfig, validateDataset, writeDataset } from './dataset.mjs'
import { mulberry } from './vendor/pengpt.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const WORKER_COUNT = 4

function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`
}

function summarizeTimes(durations) {
  const sorted = [...durations].sort((a, b) => a - b)
  const mean = sorted.reduce((total, duration) => total + duration, 0) / sorted.length
  const p90 = sorted[Math.ceil(0.9 * sorted.length) - 1]
  return `mean ${seconds(mean)}, p90 ${seconds(p90)}, max ${seconds(sorted.at(-1))}`
}

async function generate(modelPath, tasks, options, workerCount, generatedAt) {
  const workers = []
  const rows = new Array(tasks.length)
  const durations = []
  const started = performance.now()

  try {
    const runs = Array.from({ length: workerCount }, (_, id) => new Promise((accept, reject) => {
      const shard = tasks.filter(({ index }) => index % workerCount === id)
      const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
        workerData: { modelPath, tasks: shard, options },
      })
      workers.push(worker)
      let completed = 0
      worker.on('message', (message) => {
        if (message.type === 'ready') {
          console.log(`Worker ${id + 1} loaded PenGPT with SIMD in ${seconds(message.elapsedMs)}`)
          return
        }
        const { index, drawing, attempt, elapsedMs } = message
        const { word, target } = tasks[index]
        rows[index] = datasetRow(word, drawing, generatedAt, index)
        durations.push(elapsedMs)
        completed++
        console.log(`[${durations.length}/${tasks.length}] ${JSON.stringify(word)} | target ${target ?? 'auto'} | ${drawing.length} strokes | ${seconds(elapsedMs)} | attempts ${attempt}`)
      })
      worker.once('error', reject)
      worker.once('exit', (code) => {
        if (code !== 0 || completed !== shard.length) {
          reject(new Error(`Worker ${id + 1} exited with code ${code} after ${completed}/${shard.length} drawings`))
          return
        }
        accept()
      })
    }))

    await Promise.all(runs)
    validateDataset(rows, tasks.length)
    const generationTime = seconds(performance.now() - started)
    console.log(`Generated ${rows.length} drawings in ${generationTime} across ${workerCount} workers`)
    console.log(`Per drawing ${summarizeTimes(durations)}`)
    return { rows, generationTime }
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()))
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    config: { type: 'string', default: resolve(root, 'pengpt.config.json') },
    count: { type: 'string' },
    model: { type: 'string' },
    output: { type: 'string' },
  } })
  if (!values.model || !values.output) throw new Error('Pass --model and --output to generate a dataset')

  const config = JSON.parse(await readFile(values.config, 'utf8'))
  if (values.count !== undefined) config.drawingCount = Number(values.count)
  validateConfig(config)

  const words = await loadWordPool(resolve(root, config.wordSource))
  const seed = config.seed ?? randomBytes(4).readUInt32LE()
  const tasks = planDrawings(words, config.drawingCount, config.strokes, mulberry(seed))
  const workerCount = Math.min(WORKER_COUNT, tasks.length)
  const distribution = new Map()
  for (const { target } of tasks) distribution.set(target, (distribution.get(target) ?? 0) + 1)
  console.log(`Seed ${seed}, ${words.length} words in pool, ${workerCount} workers`)
  console.log(`Targets ${[...distribution].map(([target, count]) => `${target ?? 'auto'} × ${count}`).join(', ')}`)

  const options = {
    source: config.source === 'default' ? '' : config.source,
    temperature: config.temperature,
    guidance: config.guidance,
    ink: config.ink,
    simplifyTolerance: config.simplifyTolerance,
  }
  const { rows, generationTime } = await generate(resolve(values.model), tasks, options, workerCount, new Date())
  await writeDataset(resolve(values.output), rows)
  console.log(`Saved ${values.output}`)

  if (process.env.GITHUB_OUTPUT) {
    const targets = tasks.filter(({ target }) => target !== null)
    const matches = targets.filter(({ index, target }) => rows[index].drawing.length === target)
    await appendFile(process.env.GITHUB_OUTPUT, [
      `drawing_count=${rows.length}`,
      `generation_time=${generationTime}`,
      `target_count=${targets.length}`,
      `matched_targets=${matches.length}`,
    ].join('\n') + '\n')
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
