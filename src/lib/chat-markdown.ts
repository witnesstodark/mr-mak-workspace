import remarkGfm from 'remark-gfm'

// Chat messages are written for a terminal, where every line break shows.
// Markdown joins single breaks into one line and lets a numbered list that
// does not start at 1 run into the line above it, so the Conversation view
// keeps both as the terminal draws them.

type MarkdownNode = { type: string, value?: string, children?: MarkdownNode[] }

function keepLineBreaks(node: MarkdownNode) {
  if (!node.children) return
  node.children = node.children.flatMap(child => {
    if (child.type !== 'text' || !child.value?.includes('\n')) { keepLineBreaks(child); return [child] }
    return child.value.split(/\r?\n/).flatMap((value, index) => index ? [{ type: 'break' }, { type: 'text', value }] : [{ type: 'text', value }])
  })
}

const remarkLineBreaks = () => (tree: MarkdownNode) => keepLineBreaks(tree)

export const chatMarkdownPlugins = [remarkGfm, remarkLineBreaks]

const fence = /^ {0,3}(`{3,}|~{3,})/
const listItem = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const laterNumber = /^ {0,3}(?!0*1[.)])\d{1,9}[.)][ \t]+\S/

export function chatMarkdown(text: string) {
  const lines = text.split('\n')
  const result: string[] = []
  let open = ''
  let inList = false
  for (const [index, line] of lines.entries()) {
    const previous = index ? lines[index - 1] : ''
    const marker = fence.exec(line)?.[1]
    if (open) {
      if (marker && marker[0] === open[0] && marker.length >= open.length) open = ''
    } else if (marker) {
      open = marker
    } else if (line.trim()) {
      if (laterNumber.test(line) && previous.trim() && !inList) result.push('')
      if (listItem.test(line)) inList = true
      else if (!previous.trim() && !/^\s{2}/.test(line)) inList = false
    }
    result.push(line)
  }
  return result.join('\n')
}
