import remarkGfm from 'remark-gfm'

// Chat messages are written for a terminal, where every line break shows.
// Markdown joins single breaks into one line and lets a numbered list that
// does not start at 1 run into the line above it, so the Conversation view
// keeps both as the terminal draws them.

type MarkdownNode = { type: string, value?: string, url?: string, children?: MarkdownNode[] }

function keepLineBreaks(node: MarkdownNode) {
  if (!node.children) return
  node.children = node.children.flatMap(child => {
    if (child.type !== 'text' || !child.value?.includes('\n')) { keepLineBreaks(child); return [child] }
    return child.value.split(/\r?\n/).flatMap((value, index) => index ? [{ type: 'break' }, { type: 'text', value }] : [{ type: 'text', value }])
  })
}

const remarkLineBreaks = () => (tree: MarkdownNode) => keepLineBreaks(tree)

// Agents name files and folders as bare paths (E:\game\docs, `D:\Mr. Mak Workspace`),
// so absolute paths become links that the chat's link handler opens. A path in
// backticks runs to the closing backtick. A bare path may hold spaces: it goes on
// through each folder whose name has at most three spaces and ends at the first
// space after its last separator, so "D:\Mr. Mak Workspace\runtime is ready" links
// only the folder.
const head = /^(?:file:\/\/\/?)?[A-Za-z]:[\\/]/
const starts = /(?<![\w\\/.:-])(?:file:\/\/\/?)?[A-Za-z]:[\\/]/g
const stopper = /[\n"<>|*?`]|[,;] | [—–-] /
const folder = /^[^\s\\/](?:[^\\/]*[^\s\\/])?[\\/]/
const wholePath = /^(?:file:\/\/\/?)?[A-Za-z]:[\\/][^\n"<>|*?]*$/

function pathEnd(text: string, start: number, limit: number) {
  const stop = stopper.exec(text.slice(start, limit))
  if (stop) limit = start + stop.index
  let end = start + head.exec(text.slice(start))![0].length
  for (;;) {
    const rest = text.slice(end, limit), next = folder.exec(rest)
    if (next && (next[0].match(/ /g) || []).length <= 3) { end += next[0].length; continue }
    end += /^\S*/.exec(rest)![0].length
    break
  }
  // Sentence punctuation after the path, and a closing bracket the path did not open.
  for (;;) {
    const last = text[end - 1], path = text.slice(start, end)
    const open = (mark: string) => path.split(mark).length
    if (/[.,;:!?'"]/.test(last) || (last === ')' && open('(') < open(')')) || (last === ']' && open('[') < open(']'))) end--
    else return end
  }
}

function linkPaths(text: string): MarkdownNode[] {
  const found = [...text.matchAll(starts)].map(match => match.index!)
  if (!found.length) return [{ type: 'text', value: text }]
  const nodes: MarkdownNode[] = []
  let done = 0
  for (const [index, start] of found.entries()) {
    if (start < done) continue
    const end = pathEnd(text, start, found[index + 1] ?? text.length), path = text.slice(start, end)
    if (start > done) nodes.push({ type: 'text', value: text.slice(done, start) })
    nodes.push({ type: 'link', url: path, children: [{ type: 'text', value: path }] })
    done = end
  }
  if (done < text.length) nodes.push({ type: 'text', value: text.slice(done) })
  return nodes
}

function linkLocalPaths(node: MarkdownNode) {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return
  node.children = node.children.flatMap(child => {
    if (child.type === 'text' && child.value) return linkPaths(child.value)
    if (child.type === 'inlineCode' && wholePath.test(child.value?.trim() || '')) return [{ type: 'link', url: child.value!.trim(), children: [child] }]
    linkLocalPaths(child)
    return [child]
  })
}

const remarkPathLinks = () => (tree: MarkdownNode) => linkLocalPaths(tree)

export const chatMarkdownPlugins = [remarkGfm, remarkLineBreaks, remarkPathLinks]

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
