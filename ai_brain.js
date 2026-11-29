const { OpenAI } = require('openai')
const { buildHouse, countBuildingBlocks } = require('./builder')
const { goals } = require('mineflayer-pathfinder')
const { GoalFollow, GoalNear } = goals

const client = new OpenAI({
  baseURL: 'https://integrate.api.nvidia.com/v1',
  apiKey: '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'
})

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'chat_in_game',
      description: 'Sends a chat message to other players in Minecraft.',
      parameters: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'The message to send in chat.' }
        },
        required: ['message']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'stack_up_blocks',
      description: 'Jump-places blocks beneath feet (pillaring/towering up) to elevate oneself to reach high places, ledges, or elevated targets.',
      parameters: {
        type: 'object',
        properties: {
          height: { type: 'number', description: 'Number of blocks to pillar up (default 2 or 3)' }
        },
        required: ['height']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'build_starter_house',
      description: 'Fully autonomous house construction. Checks materials, gathers wood/stone if needed, crafts planks, clears build site, and constructs a proper 5x5 cottage with floor, walls, corner pillars, door opening, windows, and roof.',
      parameters: {
        type: 'object',
        properties: {
          style: { type: 'string', description: 'Style of house: cabin, starter' },
          material: { type: 'string', description: 'Primary block: oak_planks, acacia_planks, cobblestone' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'collect_resource',
      description: 'Finds, navigates to, chops/mines, and picks up dropped resource items (wood, stone, dirt, ores).',
      parameters: {
        type: 'object',
        properties: {
          resource_type: { type: 'string', description: 'Type: wood, stone, dirt, ore' },
          count: { type: 'number', description: 'Number of blocks to collect' }
        },
        required: ['resource_type', 'count']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'craft_planks_from_wood',
      description: 'Crafts collected logs in inventory into wooden planks.',
      parameters: {
        type: 'object',
        properties: {}
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'duel_or_attack',
      description: 'Engages in combat using critical hits, strafing, and sprint-resets against a mob or player.',
      parameters: {
        type: 'object',
        properties: {
          target_name: { type: 'string', description: 'Name of the target mob or player' }
        },
        required: ['target_name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'follow_player',
      description: 'Follows a player around the world using smart hunger management, auto-jump, and towering if needed.',
      parameters: {
        type: 'object',
        properties: {
          player_name: { type: 'string', description: 'Username of the player to follow' }
        },
        required: ['player_name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'stop_action',
      description: 'Stops current action and stands by.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Reason for stopping' }
        }
      }
    }
  }
]

class AIBrain {
  constructor(bot, callbacks) {
    this.bot = bot
    this.callbacks = callbacks
    this.conversationHistory = []
    this.isThinking = false
    this.lastThinkingTime = 0
  }

  reset() {
    this.isThinking = false
    this.lastThinkingTime = 0
  }

  getPerception(extraContext = '') {
    const b = this.bot
    const items = b.inventory ? b.inventory.items().map(i => `${i.name} (x${i.count})`).join(', ') : 'None'
    const pos = b.entity ? `${Math.round(b.entity.position.x)}, ${Math.round(b.entity.position.y)}, ${Math.round(b.entity.position.z)}` : 'Unknown'
    const health = b.health !== undefined ? b.health : 20
    const food = b.food !== undefined ? b.food : 20

    const foodItems = b.inventory ? b.inventory.items().filter(this.callbacks.isFood) : []
    const totalFood = foodItems.reduce((s, i) => s + i.count, 0)
    const buildingBlocks = countBuildingBlocks(b)

    const nearbyEntities = Object.values(b.entities)
      .filter(e => e !== b.entity && e.position)
      .map(e => `${e.name || e.displayName || e.username || e.type} (${Math.round(b.entity.position.distanceTo(e.position))}m)`)
      .slice(0, 6)
      .join(', ')

    return `
[BOT STATUS & TELEMETRY]
- Coordinates: ${pos}
- Health: ${health}/20 | Hunger: ${food}/20
- Food items in bag: ${totalFood} items
- Building blocks available in inventory: ${buildingBlocks}
- Full Inventory: ${items || 'Empty'}
- Nearby Entities: ${nearbyEntities || 'None nearby'}
${extraContext ? `- Context/Alert: ${extraContext}` : ''}
`.trim()
  }

  async processPlayerChat(username, message) {
    if (this.isThinking) {
      if (Date.now() - this.lastThinkingTime > 12000) {
        console.log('[AI RECOVERY] Stuck thinking state detected, auto-resetting!')
        this.isThinking = false
      } else {
        return
      }
    }

    this.isThinking = true
    this.lastThinkingTime = Date.now()

    try {
      const perception = this.getPerception()
      const userPrompt = `Player <${username}> said: "${message}"\n\n${perception}\n\nAct and respond like a real, experienced human player. Use tools as needed (stack_up_blocks, build_starter_house, follow_player, etc.)!`

      console.log(`[AI THINKING] Nemotron 3.5 Lightning processing player chat...`)

      const messages = [
        {
          role: 'system',
          content: `You are 'Antigravity', an autonomous Minecraft player powered by NVIDIA Nemotron.
You think, speak, move, and build like an experienced human player.
Actions:
- If asked to stack up, pillar, or jump-place blocks up: execute stack_up_blocks tool!
- If asked to build a house: execute build_starter_house tool!
- If asked to follow or come: execute follow_player tool!
- If asked to fight: execute duel_or_attack tool!
- If asked to stop: execute stop_action tool!`
        },
        ...this.conversationHistory.slice(-6),
        { role: 'user', content: userPrompt }
      ]

      const response = await client.chat.completions.create({
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        messages,
        tools: TOOLS,
        tool_choice: 'auto',
        max_tokens: 2048,
        temperature: 0.7
      })

      const choice = response.choices[0]
      const msg = choice.message

      if (msg.reasoning_content) {
        console.log(`\n[NEMOTRON REASONING]:\n${msg.reasoning_content}\n`)
      }

      if (msg.content) {
        this.bot.chat(msg.content)
      }

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        for (const call of msg.tool_calls) {
          const fnName = call.function.name
          let args = {}
          try { args = JSON.parse(call.function.arguments) } catch (e) {}
          console.log(`[AI TOOL CALL] Executing: ${fnName}(${JSON.stringify(args)})`)
          await this.executeTool(fnName, args, username)
        }
      }

      this.conversationHistory.push({ role: 'user', content: `<${username}>: ${message}` })
      if (msg.content) {
        this.conversationHistory.push({ role: 'assistant', content: msg.content })
      }
    } catch (err) {
      console.error('[AI BRAIN ERROR]', err.message)
      this.bot.chat("Got a momentary lag spike, let me refocus!")
    } finally {
      this.isThinking = false
    }
  }

  async executeTool(name, args, sender) {
    if (name === 'chat_in_game') {
      this.bot.chat(args.message)
    }
    else if (name === 'stack_up_blocks') {
      const h = args.height || 3
      this.bot.chat(`Pillaring up ${h} blocks!`)
      await this.callbacks.pillarUp(h)
    }
    else if (name === 'follow_player') {
      const targetName = args.player_name || sender
      const player = this.bot.players[targetName]?.entity
      if (player) {
        this.callbacks.startFollow(player)
      } else {
        this.bot.chat(`Can't see ${targetName} nearby, come into render distance!`)
      }
    }
    else if (name === 'duel_or_attack') {
      this.callbacks.startPvP(args.target_name || sender)
    }
    else if (name === 'stop_action') {
      this.callbacks.stopAll()
      this.bot.chat("Action stopped.")
    }
    else if (name === 'collect_resource') {
      const res = await this.callbacks.collectResource(args.resource_type || 'wood', args.count || 5)
      if (res.success) {
        this.bot.chat(`Gathered ${res.gathered} ${args.resource_type}!`)
      } else {
        this.bot.chat(`Had trouble finding ${args.resource_type}: ${res.error || 'unreachable'}`)
      }
    }
    else if (name === 'craft_planks_from_wood') {
      await this.callbacks.craftPlanks()
    }
    else if (name === 'build_starter_house') {
      await this.executeFullHouseWorkflow(sender)
    }
  }

  async executeFullHouseWorkflow(sender) {
    this.callbacks.setBusy(true)
    try {
      this.bot.chat("Evaluating materials for a complete 5x5 cottage with full walls, pillars, and roof...")

      let totalBlocks = countBuildingBlocks(this.bot)
      const logItem = this.bot.inventory.items().find(i => i.name.includes('_log') || i.name.includes('_stem') || i.name === 'log')
      if (logItem) {
        await this.callbacks.craftPlanks()
        totalBlocks = countBuildingBlocks(this.bot)
      }

      if (totalBlocks < 50) {
        this.bot.chat(`I have ${totalBlocks} building blocks, but a full cottage with roof needs ~60 planks. You can toss me 1 stack of planks or wait while I chop wood!`)

        const neededLogs = Math.max(8, Math.ceil((60 - totalBlocks) / 4))
        const res = await this.callbacks.collectResource('wood', neededLogs)
        if (res.success) {
          await this.callbacks.craftPlanks()
        }
      }

      await buildHouse(this.bot)
    } finally {
      this.callbacks.setBusy(false)
    }
  }
}

module.exports = { AIBrain }
