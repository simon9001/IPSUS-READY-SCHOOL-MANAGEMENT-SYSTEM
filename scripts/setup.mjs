// One-command local setup: `pnpm run setup` (plain `pnpm setup` is a pnpm
// built-in that does something else). Safe to run again: it never overwrites
// a value already in .env, and migrations and the seed are idempotent.
//
// 1. Creates .env from .env.example, pointed at the docker-compose Postgres,
//    with a freshly generated JWT_SECRET.
// 2. Starts that Postgres with Docker, unless DATABASE_URL already answers.
// 3. Applies the migrations and seeds the base data.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { connect } from 'node:net'

const LOCAL_DATABASE_URL = 'postgres://accounts:accounts_dev_password@127.0.0.1:5432/school_accounts'

function run(command, args) {
  console.log(`\n> ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' })
  return result.status === 0
}

function fail(message) {
  console.error(`\nSetup stopped: ${message}`)
  process.exit(1)
}

// ---- 1. .env
function readEnv() {
  const values = {}
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/)
    if (match) values[match[1]] = match[2]
  }
  return values
}

if (!existsSync('.env')) {
  const text = readFileSync('.env.example', 'utf8')
    .replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${LOCAL_DATABASE_URL}`)
    .replace(/^PORT=.*$/m, 'PORT=4100')
  writeFileSync('.env', text)
  console.log('Created .env from .env.example, pointed at the local Docker Postgres.')
}
if (!readEnv().JWT_SECRET) {
  const secret = randomBytes(48).toString('hex')
  writeFileSync('.env', readFileSync('.env', 'utf8').replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`))
  console.log('Generated a JWT_SECRET in .env.')
}

// A DATABASE_URL already in the environment (a devcontainer sets one) wins,
// exactly as it does for the app, since dotenv never overrides it.
const databaseUrl = process.env.DATABASE_URL || readEnv().DATABASE_URL
let target
try {
  target = new URL(databaseUrl)
} catch {
  fail(`DATABASE_URL in .env isn't a valid URL: ${databaseUrl}`)
}

// ---- 2. Postgres
function reachable() {
  return new Promise((resolve) => {
    const socket = connect({ host: target.hostname, port: Number(target.port || 5432), timeout: 1000 })
    socket.once('connect', () => (socket.destroy(), resolve(true)))
    socket.once('error', () => resolve(false))
    socket.once('timeout', () => (socket.destroy(), resolve(false)))
  })
}

if (await reachable()) {
  console.log(`Postgres is answering at ${target.hostname}:${target.port || 5432}.`)
} else {
  const local = ['127.0.0.1', 'localhost'].includes(target.hostname)
  if (!local) fail(`nothing answers at ${target.hostname}:${target.port || 5432}. Check DATABASE_URL in .env.`)
  // --wait returns once the healthcheck in docker-compose.yml passes.
  if (!run('docker', ['compose', 'up', '-d', '--wait'])) {
    fail(
      'could not start Postgres with Docker. Start Docker Desktop, or set DATABASE_URL in .env to a Postgres you already have (see README).',
    )
  }
}

// ---- 3. Schema and base data
if (!run('pnpm', ['db:migrate'])) fail('migrations failed (output above).')
if (!run('pnpm', ['db:seed'])) fail('the seed failed (output above).')

const env = readEnv()
console.log(`
Ready. Start the API with:  pnpm dev
Then check:                 curl http://localhost:${env.PORT || 3000}/health
Sign in as ${env.SEED_ADMIN_EMAIL || 'admin@school.local'} with SEED_ADMIN_PASSWORD from .env.
For a year of demo data:    pnpm db:seed-demo-users && pnpm db:seed-school`)
