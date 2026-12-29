/**
 * Response schema check shared by the OpenAI-compatible model providers.
 */

/** Extract the first JSON object from model text, tolerating code fences. */
function parseJsonObject(text) {
    const trimmed = String(text).trim()
    const unfenced = trimmed
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    return JSON.parse(unfenced)
}

/**
 * Parse and validate the assistant message content.
 * Drops `completed` items that are not configured tick items.
 * Throws on any schema violation.
 * @param {unknown} content
 * @param {string[]} tickItems
 * @returns {import('./index.js').Assessment}
 */
export function parseAssessment(content, tickItems) {
    if (typeof content !== 'string') {
        throw new Error('Model reply has no text content')
    }
    let value
    try {
        value = parseJsonObject(content)
    } catch {
        throw new Error('Model reply is not valid JSON')
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Model reply is not a JSON object')
    }
    if (
        !Array.isArray(value.completed) ||
        !value.completed.every((c) => typeof c === 'string')
    ) {
        throw new Error('Model reply: completed must be an array of strings')
    }
    if (typeof value.askedForHelp !== 'boolean') {
        throw new Error('Model reply: askedForHelp must be a boolean')
    }
    if (typeof value.rationale !== 'string') {
        throw new Error('Model reply: rationale must be a string')
    }
    const known = new Set(tickItems ?? [])
    return {
        completed: [...new Set(value.completed.filter((c) => known.has(c)))],
        askedForHelp: value.askedForHelp,
        rationale: value.rationale,
    }
}
