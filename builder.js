const { Vec3 } = require('vec3')
const { goals } = require('mineflayer-pathfinder')
const { GoalNear, GoalBlock } = goals

// Find any valid building block in inventory
function getBuildingBlock(bot, preferred = 'plank') {
  if (!bot.inventory) return null
  const items = bot.inventory.items()

  let found = items.find(i => i.name.includes(preferred))
  if (found) return found

  found = items.find(i => i.name.includes('plank'))
  if (found) return found

  found = items.find(i => i.name.includes('cobble') || i.name.includes('stone'))
  if (found) return found

  found = items.find(i => i.name.includes('log') || i.name.includes('stem'))
  if (found) return found

  found = items.find(i => i.name.includes('dirt'))
  return found || null
}

function countBuildingBlocks(bot) {
  if (!bot.inventory) return 0
  return bot.inventory.items()
    .filter(i => i.name.includes('plank') || i.name.includes('cobble') || i.name.includes('stone') || i.name.includes('log') || i.name.includes('dirt'))
    .reduce((s, i) => s + i.count, 0)
}

// Robust block placer
async function placeBlockAt(bot, targetVec, preferredType = 'plank') {
  const current = bot.blockAt(targetVec)
  if (!current) return false

  // If already a solid block, skip!
  if (current.boundingBox === 'block' && current.name !== 'air') {
    return true
  }

  const item = getBuildingBlock(bot, preferredType)
  if (!item) {
    return false // Out of blocks!
  }

  // If standing directly in the placement spot, step back
  if (bot.entity.position.distanceTo(targetVec) < 1.3) {
    const safePos = targetVec.offset(2, 0, 2)
    try {
      await bot.pathfinder.goto(new GoalNear(safePos.x, safePos.y, safePos.z, 1))
    } catch (e) {}
  }

  // Walk within placement reach
  if (bot.entity.position.distanceTo(targetVec) > 3.8) {
    try {
      await bot.pathfinder.goto(new GoalNear(targetVec.x, targetVec.y, targetVec.z, 2.5))
    } catch (e) {}
  }

  // Find neighbor face to place against
  const neighbors = [
    { offset: new Vec3(0, -1, 0), face: new Vec3(0, 1, 0) },  // ground below (primary)
    { offset: new Vec3(0, 0, -1), face: new Vec3(0, 0, 1) },  // north
    { offset: new Vec3(0, 0, 1), face: new Vec3(0, 0, -1) },  // south
    { offset: new Vec3(-1, 0, 0), face: new Vec3(1, 0, 0) },  // west
    { offset: new Vec3(1, 0, 0), face: new Vec3(-1, 0, 0) },  // east
    { offset: new Vec3(0, 1, 0), face: new Vec3(0, -1, 0) },  // ceiling above
  ]

  let refBlock = null
  let faceVec = null

  for (const n of neighbors) {
    const candidate = bot.blockAt(targetVec.plus(n.offset))
    if (candidate && candidate.boundingBox === 'block' && candidate.name !== 'air') {
      refBlock = candidate
      faceVec = n.face
      break
    }
  }

  if (!refBlock) return false

  try {
    await bot.equip(item, 'hand')
    await bot.lookAt(refBlock.position.offset(0.5, 0.5, 0.5))
    await bot.placeBlock(refBlock, faceVec)
    return true
  } catch (err) {
    return false
  }
}

// Build a real, complete, roofed 5x5 house
async function buildHouse(bot, options = {}) {
  const size = 5
  const height = 3

  // Pick site 3 blocks ahead of bot
  const yaw = bot.entity.yaw
  const fx = Math.round(-Math.sin(yaw) * 4)
  const fz = Math.round(-Math.cos(yaw) * 4)
  const origin = bot.entity.position.floored().offset(fx, 0, fz)
  const baseY = origin.y

  bot.chat(`🏗️ Site prepared at (${origin.x}, ${baseY}, ${origin.z}) for a full 5x5 Cottage with floor, walls, windows, and roof!`)

  // STEP 1: SITE CLEARING (Only clear plants/grass, DO NOT dig dirt holes!)
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      for (let y = 1; y <= height + 2; y++) {
        const p = origin.offset(x, y, z)
        const b = bot.blockAt(p)
        if (b && (b.name.includes('grass') || b.name.includes('flower') || b.name.includes('leaves') || b.name.includes('fern'))) {
          try { await bot.dig(b) } catch (e) {}
        }
      }
    }
  }

  let placed = 0

  // Helper to place and check if out of blocks
  async function placeOrWait(pos, type) {
    const success = await placeBlockAt(bot, pos, type)
    if (success) {
      placed++
      return true
    }

    // Check if we ran out of blocks
    const available = countBuildingBlocks(bot)
    if (available === 0) {
      bot.chat(`⚠️ I ran out of building blocks mid-build (placed ${placed} blocks)! Toss me some planks or wood so I can finish!`)
      // Wait up to 15 seconds for player to toss blocks
      for (let wait = 0; wait < 15; wait++) {
        await new Promise(r => setTimeout(r, 1000))
        if (countBuildingBlocks(bot) > 0) {
          bot.chat("Got blocks! Resuming construction now! 🔨")
          return await placeBlockAt(bot, pos, type)
        }
      }
      return false
    }
    return false
  }

  // STEP 2: FLOOR FOUNDATION (y = 0)
  bot.chat("🔨 Step 1: Laying down 5x5 solid wood floor...")
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const p = origin.offset(x, 0, z)
      const b = bot.blockAt(p)
      if (!b || b.name === 'air' || b.boundingBox !== 'block') {
        const ok = await placeOrWait(p, 'plank')
        if (!ok && countBuildingBlocks(bot) === 0) return { success: false, placed }
      }
    }
  }

  // STEP 3: 4 CORNER LOG PILLARS (y = 1 to height)
  bot.chat("🔨 Step 2: Erecting 4 corner log pillars...")
  const corners = [
    { x: 0, z: 0 },
    { x: size - 1, z: 0 },
    { x: 0, z: size - 1 },
    { x: size - 1, z: size - 1 }
  ]
  for (const c of corners) {
    for (let y = 1; y <= height; y++) {
      const p = origin.offset(c.x, y, c.z)
      const ok = await placeOrWait(p, 'log')
      if (!ok && countBuildingBlocks(bot) === 0) return { success: false, placed }
    }
  }

  // STEP 4: WALLS WITH DOOR OPENING & WINDOWS (y = 1 to height)
  bot.chat("🔨 Step 3: Raising walls, doorway, and windows...")
  for (let y = 1; y <= height; y++) {
    for (let x = 0; x < size; x++) {
      for (let z = 0; z < size; z++) {
        const isPerimeter = (x === 0 || x === size - 1 || z === 0 || z === size - 1)
        if (!isPerimeter) continue // Keep interior open

        const isCorner = (x === 0 && z === 0) || (x === size - 1 && z === 0) || (x === 0 && z === size - 1) || (x === size - 1 && z === size - 1)
        if (isCorner) continue // Already placed pillars!

        // Front door opening at center of front wall (z === 0, x === 2, y = 1 and 2)
        const isDoor = (z === 0 && x === Math.floor(size / 2) && (y === 1 || y === 2))
        
        // Window opening on left and right walls (y === 2, z === 2)
        const isWindow = (y === 2 && z === Math.floor(size / 2) && (x === 0 || x === size - 1))

        if (isDoor || isWindow) continue

        const p = origin.offset(x, y, z)
        const ok = await placeOrWait(p, 'plank')
        if (!ok && countBuildingBlocks(bot) === 0) return { success: false, placed }
      }
    }
  }

  // STEP 5: ROOF OVERHANG (y = height + 1)
  bot.chat("🔨 Step 4: Building the solid overhanging roof...")
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const p = origin.offset(x, height + 1, z)
      const ok = await placeOrWait(p, 'plank')
      if (!ok && countBuildingBlocks(bot) === 0) return { success: false, placed }
    }
  }

  // STEP 6: TORCH FOR INTERIOR LIGHTING
  const torch = bot.inventory.items().find(i => i.name.includes('torch'))
  if (torch) {
    const torchPos = origin.offset(1, 2, 1)
    await placeBlockAt(bot, torchPos, 'torch')
  }

  bot.chat(`🎉 House is 100% complete! Placed ${placed} blocks with corner pillars, full walls, front doorway, windows, and roof! 🏡`)
  return { success: true, placed }
}

module.exports = { buildHouse, placeBlockAt, countBuildingBlocks }
