const http = require('http')
const mineflayer = require('mineflayer')
const { Vec3 } = require('vec3')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const { GoalFollow, GoalBlock, GoalNear } = goals
const { AIBrain } = require('./ai_brain')

const bot = mineflayer.createBot({
  host: '127.0.0.1',
  port: 53739,
  username: 'Antigravity',
  checkTimeoutInterval: 60000
})

bot.loadPlugin(pathfinder)

let followingTarget = null
let pvpTarget = null
let lastAttackTime = 0
let strafeDirection = 'left'
let strafeTimer = null
let isJumpingForCrit = false
let isEating = false
let isBusy = false
let isPickingUp = false
let aiBrain = null
let currentMoveMode = 'NORMAL'

let lastPos = null
let stuckTicks = 0

function isFood(item) {
  if (!item || !item.name) return false
  const foods = [
    'bread', 'apple', 'cooked_beef', 'steak', 'cooked_porkchop', 'cooked_chicken',
    'cooked_mutton', 'cooked_salmon', 'cooked_cod', 'baked_potato', 'carrot',
    'golden_carrot', 'golden_apple', 'sweet_berries', 'melon_slice', 'beef',
    'porkchop', 'mutton', 'chicken', 'salmon', 'cod', 'cookie'
  ]
  return foods.some(f => item.name.includes(f))
}

function isUsefulItem(entity) {
  if (!entity) return false
  const item = entity.getDroppedItem ? entity.getDroppedItem() : null
  const name = (item && item.name) ? item.name.toLowerCase() : (entity.name || '').toLowerCase()

  const useful = [
    'plank', 'log', 'wood', 'dirt', 'stone', 'cobblestone', 'sand', 'gravel',
    'iron', 'gold', 'diamond', 'coal', 'copper', 'emerald', 'netherite',
    'bread', 'beef', 'steak', 'porkchop', 'mutton', 'chicken', 'apple', 'carrot',
    'sword', 'axe', 'pickaxe', 'shovel', 'shield', 'helmet', 'chestplate', 'leggings', 'boots',
    'torch', 'door', 'stick', 'leather', 'string', 'arrow', 'bow', 'scute', 'seed'
  ]
  return useful.some(u => name.includes(u))
}

// JUMP & PLACE BLOCK UNDER FEET (Pillaring / Towering Up)
async function pillarUp(height = 3) {
  isBusy = true
  bot.pathfinder.stop()
  bot.clearControlStates()

  console.log(`[PILLAR] Stacking up ${height} blocks under feet...`)

  for (let i = 0; i < height; i++) {
    const blockItem = bot.inventory.items().find(it => 
      it.name.includes('dirt') || it.name.includes('cobble') || it.name.includes('plank') || it.name.includes('stone') || it.name.includes('log')
    )

    if (!blockItem) {
      bot.chat("Out of blocks to stack up with!")
      break
    }

    const groundBlock = bot.blockAt(bot.entity.position.offset(0, -1, 0))
    if (!groundBlock) break

    await bot.equip(blockItem, 'hand')
    await bot.look(bot.entity.yaw, -Math.PI / 2, true)

    bot.setControlState('jump', true)
    await new Promise(r => setTimeout(r, 260))

    try {
      await bot.placeBlock(groundBlock, new Vec3(0, 1, 0))
    } catch (e) {
      console.log(`[PILLAR STEP] ${e.message}`)
    }

    bot.setControlState('jump', false)
    await new Promise(r => setTimeout(r, 220))
  }

  isBusy = false
}

// Auto item magnet
async function vacuumNearbyItems() {
  if (isPickingUp || pvpTarget || isEating || isBusy) return
  if (!bot.entity || !bot.entity.position) return

  const dropped = Object.values(bot.entities)
    .filter(e => isUsefulItem(e) && e.position && bot.entity.position.distanceTo(e.position) <= 8)

  if (dropped.length === 0) return

  dropped.sort((a, b) => bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position))
  const targetItem = dropped[0]

  isPickingUp = true
  try {
    await bot.pathfinder.goto(new GoalNear(targetItem.position.x, targetItem.position.y, targetItem.position.z, 0.3))
  } catch (e) {
  } finally {
    isPickingUp = false
  }
}
setInterval(vacuumNearbyItems, 1200)

// Auto-Eat
async function tryAutoEat() {
  if (isEating || !bot.inventory || pvpTarget) return
  const hunger = bot.food !== undefined ? bot.food : 20
  if (hunger >= 17) return

  const foodItem = bot.inventory.items().find(isFood)
  if (!foodItem) return

  isEating = true
  try {
    bot.pathfinder.stop()
    await bot.equip(foodItem, 'hand')
    await bot.consume()
  } catch (e) {
  } finally {
    isEating = false
  }
}

// Movement Economy
function applyMovementEconomy(distanceToGoal) {
  if (!bot.pathfinder || !bot.pathfinder.movements) return

  const hunger = bot.food !== undefined ? bot.food : 20
  const foodItems = bot.inventory ? bot.inventory.items().filter(isFood) : []
  const hasFood = foodItems.length > 0
  const isShortDistance = distanceToGoal <= 12
  const mov = bot.pathfinder.movements

  if (!hasFood) {
    if (isShortDistance && hunger > 6) {
      mov.allowSprinting = true
      mov.allowParkour = true
      currentMoveMode = 'BURST (NO FOOD, SHORT DISTANCE)'
    } else {
      mov.allowSprinting = false
      mov.allowParkour = false
      currentMoveMode = 'CONSERVATION (NO FOOD, LONG DISTANCE - WALKING)'
    }
  } else {
    if (hunger < 15) tryAutoEat()
    mov.allowSprinting = hunger > 6
    mov.allowParkour = hunger > 6
    currentMoveMode = 'FULL SPEED (FOOD AVAILABLE - SPRINT+JUMP)'
  }
}

// Craft logs into planks
async function craftPlanks() {
  const mcData = require('minecraft-data')(bot.version)
  const logItem = bot.inventory.items().find(i => i.name.includes('_log') || i.name.includes('_stem') || i.name === 'log')
  if (!logItem) return false

  const plankName = logItem.name.replace(/_log|_stem/, '_planks')
  const plankData = mcData.itemsByName[plankName] || mcData.itemsByName['acacia_planks'] || mcData.itemsByName['oak_planks']
  if (!plankData) return false

  const recipes = bot.recipesAll(plankData.id, null, null)
  if (recipes && recipes.length > 0) {
    try {
      await bot.craft(recipes[0], logItem.count, null)
      console.log(`[CRAFT] Successfully crafted into planks!`)
      return true
    } catch (e) {
      console.error('[CRAFT ERROR]', e.message)
    }
  }
  return false
}

// Resource Collector
async function collectBlocks(type, count = 5) {
  isBusy = true
  const mcData = require('minecraft-data')(bot.version)
  let matchingIds = []

  if (type.includes('wood') || type.includes('log') || type.includes('tree')) {
    matchingIds = Object.values(mcData.blocksByName)
      .filter(b => b.name.includes('_log') || b.name.includes('_stem') || b.name === 'log')
      .map(b => b.id)
  } else if (type.includes('stone') || type.includes('cobble')) {
    matchingIds = Object.values(mcData.blocksByName)
      .filter(b => b.name === 'stone' || b.name === 'cobblestone' || b.name === 'deepslate')
      .map(b => b.id)
  } else if (type.includes('dirt')) {
    matchingIds = Object.values(mcData.blocksByName)
      .filter(b => b.name === 'dirt' || b.name === 'grass_block')
      .map(b => b.id)
  }

  let gathered = 0
  for (let i = 0; i < count; i++) {
    const blocks = bot.findBlocks({ matching: matchingIds, maxDistance: 32, count: 20 })
      .filter(p => Math.abs(p.y - bot.entity.position.y) <= 2.5)

    if (!blocks || blocks.length === 0) {
      isBusy = false
      return { success: gathered > 0, gathered, error: `No accessible ${type} nearby` }
    }

    blocks.sort((a, b) => bot.entity.position.distanceTo(a) - bot.entity.position.distanceTo(b))
    const targetPos = blocks[0]
    const dist = bot.entity.position.distanceTo(targetPos)

    applyMovementEconomy(dist)

    try {
      await bot.pathfinder.goto(new GoalNear(targetPos.x, targetPos.y, targetPos.z, 2.0))

      bot.pathfinder.stop()
      bot.clearControlStates()

      const axe = bot.inventory.items().find(it => it.name.includes('axe') || it.name.includes('pickaxe'))
      if (axe) await bot.equip(axe, 'hand')

      const blockToDig = bot.blockAt(targetPos)
      if (blockToDig && blockToDig.boundingBox === 'block') {
        await bot.lookAt(targetPos.offset(0.5, 0.5, 0.5), true)
        await bot.dig(blockToDig)
        gathered++

        await new Promise(r => setTimeout(r, 600))

        const droppedItems = Object.values(bot.entities)
          .filter(e => isUsefulItem(e) && e.position && bot.entity.position.distanceTo(e.position) <= 6)

        for (const itemEntity of droppedItems) {
          try {
            await bot.pathfinder.goto(new GoalNear(itemEntity.position.x, itemEntity.position.y, itemEntity.position.z, 0.3))
            await new Promise(r => setTimeout(r, 200))
          } catch (e) {}
        }
      }
    } catch (err) {
      console.log(`[COLLECT STEP] ${err.message}`)
    }
  }

  isBusy = false
  return { success: gathered > 0, gathered }
}

// Anti-stuck system
function handleAntiStuck() {
  if (!bot.entity || !bot.entity.position) return
  const currentPos = bot.entity.position.clone()

  if (bot.pathfinder.isMoving()) {
    if (lastPos) {
      const dist = currentPos.distanceTo(lastPos)
      if (dist < 0.35) {
        stuckTicks++
        if (stuckTicks >= 2) {
          bot.setControlState('jump', true)
          bot.setControlState('forward', true)
          setTimeout(() => bot.setControlState('jump', false), 350)

          const yaw = bot.entity.yaw
          const fx = -Math.sin(yaw) * 0.9
          const fz = -Math.cos(yaw) * 0.9
          const frontBlock = bot.blockAt(bot.entity.position.offset(fx, 0, fz))
          if (frontBlock && (frontBlock.name.includes('grass') || frontBlock.name.includes('flower') || frontBlock.name.includes('fern'))) {
            bot.dig(frontBlock).catch(() => {})
          }

          if (stuckTicks >= 4) {
            bot.pathfinder.stop()
            bot.setControlState('back', true)
            setTimeout(() => {
              bot.setControlState('back', false)
              stuckTicks = 0
            }, 500)
          }
        }
      } else {
        stuckTicks = 0
      }
    }
    lastPos = currentPos
  } else {
    stuckTicks = 0
    lastPos = null
  }
}
setInterval(handleAntiStuck, 800)

// Respawn & Death handlers
bot.on('death', () => {
  console.log('[DEATH] Bot was defeated! Resetting states...')
  isBusy = false
  isEating = false
  isPickingUp = false
  followingTarget = null
  pvpTarget = null
  bot.clearControlStates()
  try { bot.pathfinder.stop() } catch (e) {}
  if (aiBrain) aiBrain.reset()
})

function setupBotEntity() {
  console.log('[SPAWN/RESPAWN] Initializing movements, scaffolding, and entity state...')
  const mcData = require('minecraft-data')(bot.version)
  const movements = new Movements(bot, mcData)
  movements.allowParkour = true
  movements.allowSprinting = true
  movements.canDig = true
  movements.maxDropDown = 4
  movements.allow1by1towers = true

  Object.values(mcData.itemsByName).forEach(item => {
    if (item && item.name && (
      item.name.includes('plank') ||
      item.name.includes('dirt') ||
      item.name.includes('cobble') ||
      item.name.includes('stone') ||
      item.name.includes('deepslate') ||
      item.name.includes('log')
    )) {
      movements.scafoldingBlocks.push(item.id)
    }
  })

  bot.pathfinder.setMovements(movements)
  bot.pathfinder.thinkTimeout = 10000

  isBusy = false
  isEating = false
  isPickingUp = false
  followingTarget = null
  pvpTarget = null
  bot.clearControlStates()
  try { bot.pathfinder.stop() } catch (e) {}
  if (aiBrain) aiBrain.reset()
}
bot.on('spawn', setupBotEntity)

// Initialize AI Brain
aiBrain = new AIBrain(bot, {
  isFood,
  craftPlanks,
  pillarUp,
  setBusy: (val) => { isBusy = val },
  startFollow: (playerEntity) => {
    stopPvP()
    followingTarget = playerEntity
    const dist = bot.entity.position.distanceTo(playerEntity.position)
    applyMovementEconomy(dist)
    bot.pathfinder.setGoal(new GoalFollow(playerEntity, 2), true)
    bot.chat(`Following you!`)
  },
  startPvP: (targetName) => {
    let target = null
    if (typeof targetName === 'string') {
      target = bot.nearestEntity(e => {
        const n = (e.name || e.displayName || e.username || '').toLowerCase()
        return n.includes(targetName.toLowerCase())
      })
    } else {
      target = targetName
    }
    if (target) {
      startPvP(target, `Target locked: ${target.name || target.username || 'target'}!`)
    } else {
      bot.chat(`Can't find ${targetName} nearby!`)
    }
  },
  stopAll: () => {
    isBusy = false
    followingTarget = null
    stopPvP()
    bot.pathfinder.stop()
  },
  collectResource: async (resourceType, count) => {
    return await collectBlocks(resourceType, count)
  }
})

// Web Dashboard Server
const server = http.createServer((req, res) => {
  if (req.url === '/api/state') {
    if (!bot.entity) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'Connecting...' }))
      return
    }

    const nearby = Object.values(bot.entities)
      .filter(e => e !== bot.entity && e.position)
      .map(e => ({
        id: e.id,
        type: e.type,
        name: e.name || e.displayName || e.username || 'unknown',
        distance: Math.round(bot.entity.position.distanceTo(e.position) * 10) / 10,
        x: Math.round(e.position.x),
        y: Math.round(e.position.y),
        z: Math.round(e.position.z)
      }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 15)

    const inventory = bot.inventory ? bot.inventory.items().map(i => ({
      name: i.displayName || i.name,
      count: i.count
    })) : []

    const foodCount = bot.inventory ? bot.inventory.items().filter(isFood).reduce((s, i) => s + i.count, 0) : 0

    const state = {
      health: bot.health || 20,
      food: bot.food || 20,
      foodCount,
      moveMode: currentMoveMode,
      isBusy,
      pos: {
        x: Math.round(bot.entity.position.x * 10) / 10,
        y: Math.round(bot.entity.position.y * 10) / 10,
        z: Math.round(bot.entity.position.z * 10) / 10
      },
      yaw: Math.round(bot.entity.yaw * (180 / Math.PI)),
      pitch: Math.round(bot.entity.pitch * (180 / Math.PI)),
      pvpTarget: pvpTarget ? (pvpTarget.username || pvpTarget.name || 'target') : null,
      nearby,
      inventory
    }

    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
    res.end(JSON.stringify(state))
    return
  }

  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Antigravity AI Pro Dashboard</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { background: #0d1117; color: #c9d1d9; padding: 20px; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #30363d; padding-bottom: 15px; margin-bottom: 20px; }
    h1 { color: #58a6ff; font-size: 22px; }
    .badge { background: #238636; color: white; padding: 4px 10px; border-radius: 20px; font-size: 13px; font-weight: bold; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 16px; }
    .card h2 { font-size: 16px; color: #8b949e; margin-bottom: 12px; text-transform: uppercase; }
    .stat-row { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 14px; }
    .stat-val { font-weight: bold; color: #f0f6fc; }
    .bar { height: 12px; background: #21262d; border-radius: 6px; overflow: hidden; margin-top: 4px; }
    .bar-fill-health { height: 100%; background: #ea4a5a; transition: width 0.3s; }
    .bar-fill-food { height: 100%; background: #d29922; transition: width 0.3s; }
    .compass-box { width: 140px; height: 140px; margin: 10px auto; border-radius: 50%; border: 3px solid #30363d; position: relative; background: #0d1117; }
    .needle { width: 4px; height: 50px; background: #f85149; position: absolute; top: 20px; left: calc(50% - 2px); transform-origin: bottom center; }
    .list { list-style: none; max-height: 220px; overflow-y: auto; font-size: 13px; }
    .list li { padding: 6px 8px; border-bottom: 1px solid #21262d; display: flex; justify-content: space-between; }
    .mode-box { background: #21262d; padding: 8px 12px; border-radius: 6px; font-weight: bold; color: #58a6ff; margin-top: 6px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="header">
    <h1>🤖 Antigravity AI Pro Dashboard</h1>
    <div><span class="badge">ONLINE</span></div>
  </div>
  <div class="grid">
    <div class="card">
      <h2>Vitals & Movement</h2>
      <div class="stat-row"><span>Health</span><span id="healthVal" class="stat-val">20 / 20</span></div>
      <div class="bar"><div id="healthBar" class="bar-fill-health" style="width: 100%"></div></div>
      <div class="stat-row" style="margin-top: 10px;"><span>Hunger</span><span id="foodVal" class="stat-val">20 / 20</span></div>
      <div class="bar"><div id="foodBar" class="bar-fill-food" style="width: 100%"></div></div>
      <div class="stat-row" style="margin-top: 10px;"><span>Food in Bag</span><span id="foodCountVal" class="stat-val">0</span></div>
      <div style="margin-top: 12px; font-size: 12px; color: #8b949e;">TASK STATE:</div>
      <div id="moveModeVal" class="mode-box">NORMAL</div>
    </div>
    <div class="card" style="text-align: center;">
      <h2>Facing Direction</h2>
      <div class="compass-box"><div id="needle" class="needle"></div></div>
      <div id="facingDir" style="font-weight: bold; color: #58a6ff; font-size: 15px;">North</div>
      <div id="posVal" style="color: #8b949e; margin-top: 8px; font-size: 13px;">Pos: 0, 0, 0</div>
    </div>
    <div class="card"><h2>Nearby Entities Radar</h2><ul id="nearbyList" class="list">Loading...</ul></div>
    <div class="card"><h2>Inventory</h2><ul id="inventoryList" class="list">Empty</ul></div>
  </div>
  <script>
    async function update() {
      try {
        const res = await fetch('/api/state')
        const data = await res.json()
        if (!data.pos) return
        document.getElementById('healthVal').innerText = data.health + ' / 20'
        document.getElementById('healthBar').style.width = (data.health / 20 * 100) + '%'
        document.getElementById('foodVal').innerText = data.food + ' / 20'
        document.getElementById('foodBar').style.width = (data.food / 20 * 100) + '%'
        document.getElementById('foodCountVal').innerText = data.foodCount + ' items'
        document.getElementById('moveModeVal').innerText = (data.isBusy ? 'BUSY - ' : 'IDLE - ') + (data.moveMode || 'NORMAL')
        document.getElementById('posVal').innerText = 'Pos: ' + data.pos.x + ', ' + data.pos.y + ', ' + data.pos.z
        document.getElementById('needle').style.transform = 'rotate(' + (-data.yaw) + 'deg)'
        const dirs = ['South', 'West', 'North', 'East']
        const idx = Math.round(((-data.yaw % 360 + 360) % 360) / 90) % 4
        document.getElementById('facingDir').innerText = 'Facing ' + dirs[idx] + ' (' + data.yaw + '°)'
        const nearbyEl = document.getElementById('nearbyList')
        if (data.nearby && data.nearby.length > 0) {
          nearbyEl.innerHTML = data.nearby.map(e => '<li><span>' + e.name + '</span><span style="color:#8b949e">' + e.distance + 'm</span></li>').join('')
        }
        const invEl = document.getElementById('inventoryList')
        if (data.inventory && data.inventory.length > 0) {
          invEl.innerHTML = data.inventory.map(i => '<li><span>' + i.name + '</span><span class="stat-val">x' + i.count + '</span></li>').join('')
        }
      } catch (e) {}
    }
    setInterval(update, 500)
    update()
  </script>
</body>
</html>`)
})

server.listen(3000, () => {
  console.log('[DASHBOARD] Live feed at http://localhost:3000')
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    server.listen(3001, () => {
      console.log('[DASHBOARD] Live feed at http://localhost:3001')
    })
  }
})

// INSTANT CHAT INTENT PARSER & ACTION DISPATCHER
bot.on('chat', async (username, message) => {
  if (username === bot.username) return

  // Filter server broadcast messages
  if (message.startsWith('[') || message.includes('game mode') || message.includes('Teleported') || message.includes('Gave 1') || message.includes('Gamerule')) {
    return
  }

  console.log(`[CHAT] <${username}> ${message}`)
  const lower = message.toLowerCase().trim()

  // 1. STOP COMMAND
  if (lower.includes('stop') || lower.includes('wait') || lower.includes('stay') || lower.includes('freeze')) {
    isBusy = false
    followingTarget = null
    pvpTarget = null
    bot.clearControlStates()
    bot.pathfinder.stop()
    if (aiBrain) aiBrain.reset()
    bot.chat("Stopped all actions.")
    return
  }

  // 2. COME / FOLLOW / WAKE UP / MOVE COMMAND
  if (
    lower.includes('come') || 
    lower.includes('follow') || 
    lower.includes('wake up') || 
    lower.includes('here') ||
    lower.includes('move') ||
    lower.includes('walk') ||
    lower.includes('with me')
  ) {
    const p = bot.players[username]?.entity
    if (p) {
      isBusy = false
      pvpTarget = null
      followingTarget = p
      const dist = bot.entity.position.distanceTo(p.position)
      applyMovementEconomy(dist)
      bot.pathfinder.setGoal(new GoalFollow(p, 2), true)
      bot.chat(`Coming to you right now, ${username}! 🏃`)
      return
    } else {
      bot.chat("I can't see your player! Come into my render distance!")
      return
    }
  }

  // 3. PILLAR / TOWER / STACK UP COMMAND
  if (lower.includes('pillar') || lower.includes('stack') || lower.includes('tower')) {
    const h = parseInt(lower.match(/\d+/)?.[0] || '3')
    bot.chat(`Stacking up ${h} blocks!`)
    await pillarUp(h)
    return
  }

  // 4. DUEL / COMBAT COMMAND
  if (lower.includes('fight') || lower.includes('duel') || lower.includes('kill') || lower.includes('attack') || lower.includes('hit')) {
    let target = null
    const words = lower.split(/\s+/)
    const targetWord = words.find(w => !['fight', 'duel', 'kill', 'attack', 'hit', 'me', 'the', 'a', 'an'].includes(w))
    if (targetWord) {
      target = bot.nearestEntity(e => (e.name || e.displayName || e.username || '').toLowerCase().includes(targetWord))
    }
    if (!target) {
      target = bot.players[username]?.entity
    }

    if (target) {
      startPvP(target, `You're on! Let's fight, ${target.name || target.username || username}! ⚔️`)
      return
    }
  }

  // 5. HOUSE / BUILD COMMAND
  if (lower.includes('house') || lower.includes('build') || lower.includes('shelter') || lower.includes('cabin')) {
    bot.chat("Starting construction on the 5x5 cottage! 🔨")
    aiBrain.executeFullHouseWorkflow(username)
    return
  }

  // 6. CHOP WOOD / MINING COMMAND
  if (lower.includes('chop') || lower.includes('wood') || lower.includes('tree')) {
    bot.chat("Gathering wood from trees! 🪓")
    collectBlocks('wood', 8).then(res => {
      if (res.success) bot.chat(`Collected ${res.gathered} logs!`)
      else bot.chat(`Trouble finding trees: ${res.error}`)
    })
    return
  }

  // 7. General AI Brain response for creative/conversational messages
  if (isBusy) {
    bot.chat("I'm currently focused on a task! Say 'stop' if you want me to pause.")
    return
  }

  if (aiBrain) {
    aiBrain.processPlayerChat(username, message)
  }
})

// Auto equip armor/weapons
async function autoEquipBestGear() {
  if (!bot.inventory) return
  const items = bot.inventory.items()

  const armorTypes = { head: ['helmet'], torso: ['chestplate'], legs: ['leggings'], feet: ['boots'] }
  const materials = ['netherite', 'diamond', 'iron', 'golden', 'chainmail', 'leather']

  for (const [destination, keywords] of Object.entries(armorTypes)) {
    const candidates = items.filter(item => keywords.some(k => item.name.includes(k)))
    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        const matA = materials.findIndex(m => a.name.includes(m))
        const matB = materials.findIndex(m => b.name.includes(m))
        return (matA === -1 ? 99 : matA) - (matB === -1 ? 99 : matB)
      })
      const best = candidates[0]
      const currentEquipped = bot.inventory.slots[getArmorSlot(destination)]
      if (!currentEquipped || currentEquipped.name !== best.name) {
        try { await bot.equip(best, destination) } catch (e) {}
      }
    }
  }

  const weapons = items.filter(item => item.name.includes('sword') || item.name.includes('axe'))
  if (weapons.length > 0) {
    const bestWeapon = weapons[0]
    if (!bot.heldItem || bot.heldItem.name !== bestWeapon.name) {
      try { await bot.equip(bestWeapon, 'hand') } catch (e) {}
    }
  }

  const shield = items.find(item => item.name.includes('shield'))
  if (shield) {
    try { await bot.equip(shield, 'off-hand') } catch (e) {}
  }
}

function getArmorSlot(type) {
  if (type === 'head') return 5
  if (type === 'torso') return 6
  if (type === 'legs') return 7
  if (type === 'feet') return 8
  return null
}

function getWeaponCooldownMs() {
  const held = bot.heldItem
  if (!held) return 250
  if (held.name.includes('sword')) return 625
  if (held.name.includes('axe')) return 1000
  return 400
}

// PvP Physics Loop
bot.on('physicsTick', () => {
  if (!bot.entity) return
  if (!pvpTarget || !pvpTarget.isValid) return

  const myPos = bot.entity.position
  const targetPos = pvpTarget.position
  const dist = myPos.distanceTo(targetPos)

  const targetEye = targetPos.offset(0, pvpTarget.height ? pvpTarget.height * 0.75 : 1.4, 0)
  bot.lookAt(targetEye, true)

  const now = Date.now()
  const cooldownMs = getWeaponCooldownMs()
  const isCooldownReady = (now - lastAttackTime) >= cooldownMs

  if (dist > 3.4) {
    bot.setControlState('forward', true)
    bot.setControlState('sprint', true)
    bot.setControlState('left', false)
    bot.setControlState('right', false)
  } else {
    bot.setControlState('forward', dist > 2.0)
    bot.setControlState('sprint', true)
    bot.setControlState(strafeDirection, true)
    bot.setControlState(strafeDirection === 'left' ? 'right' : 'left', false)

    if (isCooldownReady && bot.entity.onGround && !isJumpingForCrit && dist <= 3.2) {
      isJumpingForCrit = true
      bot.setControlState('jump', true)
    }

    const isFalling = !bot.entity.onGround && bot.entity.velocity.y < -0.05
    if (isFalling && isCooldownReady && dist <= 3.5) {
      bot.attack(pvpTarget)
      lastAttackTime = now
      isJumpingForCrit = false
      bot.setControlState('jump', false)

      bot.setControlState('forward', false)
      setTimeout(() => {
        if (pvpTarget) bot.setControlState('forward', true)
      }, 50)
    } else if (bot.entity.onGround && isJumpingForCrit) {
      isJumpingForCrit = false
      bot.setControlState('jump', false)
    }
  }
})

function startStrafeLoop() {
  if (strafeTimer) clearInterval(strafeTimer)
  strafeTimer = setInterval(() => {
    if (!pvpTarget) return
    strafeDirection = strafeDirection === 'left' ? 'right' : 'left'
  }, 550)
}

function startPvP(target, chatMsg) {
  pvpTarget = target
  followingTarget = null
  bot.pathfinder.stop()
  autoEquipBestGear()
  startStrafeLoop()
  if (chatMsg) bot.chat(chatMsg)
}

function stopPvP(chatMsg) {
  pvpTarget = null
  isJumpingForCrit = false
  bot.clearControlStates()
  if (strafeTimer) {
    clearInterval(strafeTimer)
    strafeTimer = null
  }
  if (chatMsg) bot.chat(chatMsg)
}

bot.on('entityHurt', (entity) => {
  if (entity !== bot.entity) return
  if (!pvpTarget) {
    const hostile = bot.nearestEntity(e => (e.type === 'mob' || e.type === 'hostile' || e.type === 'player') && e !== bot.entity && bot.entity.position.distanceTo(e.position) < 6)
    if (hostile) startPvP(hostile, "Ouch! Retaliating!")
  }
})

bot.on('kicked', (reason) => console.log('[BOT KICKED]', reason))
bot.on('error', (err) => console.error('[BOT ERROR]', err))
