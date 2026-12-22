import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// Read a clean checkout as text only. Never import upstream test modules or run their fixtures.
const root = resolve(process.argv[2] ?? '../DS-Bot')
const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
const revision = git('rev-parse', 'HEAD')
if (git('status', '--porcelain', '--', 'ds-bot/test', 'ds-bot/package.json'))
  throw new Error('Use an unmodified DS-Bot test tree so that source links resolve exactly.')
const base = `https://github.com/Fei-Craft/DS-Bot/blob/${revision}/ds-bot`
const pkg = join(root, 'ds-bot')
const version: string = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version
const tests = join(pkg, 'test')
const files = readdirSync(tests, { recursive: true, encoding: 'utf8' })
  .map(name => name.replaceAll('\\', '/'))
  .filter(name => /^(?:browser\/)?[^/]+\.test\.js$/.test(name))
  .sort()

interface Entry {
  line: number
  title: string
  nested: boolean
  dynamic: boolean
}

const focus = /\b(?:local[-_ ]?agents?|local-(?:codex-cli|claude-code|antigravity)|codex|claude(?: code)?|antigravity|agy|acp|AcpEngine|LocalAgentAdapter|ClaudeEngine|CodexEngine|LoopbackMcp|localAgentModels|localAgentsEndpoint|requestLocalApproval|localTeamCall|installLocalAgents|ask_user_question|AskUserQuestion|requestUserInput)\b/i

function index(file: string) {
  const source = readFileSync(join(tests, file), 'utf8')
  const suite = /^(?:local-agents?\b|context-pr2-local-agents\b|(?:acp|claude|codex)-)/.test(file)
  const direct = /['"][^'"\n]*\/src\/host\/local-agents\//.test(source)
  const entries: Entry[] = []
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const names = new Set(['test', 'it'])
  for (const stmt of ast.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== 'node:test')
      continue
    const imports = stmt.importClause?.namedBindings
    if (imports && ts.isNamedImports(imports)) {
      for (const binding of imports.elements) {
        if (['test', 'it'].includes((binding.propertyName ?? binding.name).text))
          names.add(binding.name.text)
      }
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(ast)
      const nested = /^(?:t|subtest|phase|ctx)\.test$/.test(callee)
      const declarer = callee.replace(/\.(?:skip|todo|only)$/, '')
      if ((nested || names.has(declarer)) && (suite || direct || focus.test(node.getText(ast)))) {
        const first = node.arguments[0]
        const literal = first && ts.isStringLiteralLike(first)
        const title = literal ? first.text : first?.getText(ast) ?? '(unnamed)'
        entries.push({ line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1, title, nested, dynamic: !literal })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  if ((suite || direct) && !entries.length)
    throw new Error(`Check unrecognized test declarations in ${file}`)
  return { file, entries, group: suite ? 0 : direct ? 1 : 2 }
}

const included = files.map(index).filter(item => item.entries.length > 0)
const rows = included.flatMap(item => item.entries)
const nested = rows.filter(item => item.nested).length
const dynamic = rows.filter(item => item.dynamic).length
const examples = 'https://github.com/Fei-Craft/DS-Bot/blob/e818174f1d48b06150989ee21239c2ed5bf05e66/ds-bot/test'
const sourceLink = (file: string, line: number) => `${examples}/${file}.test.js#L${line}`
const anchor = (file: string) => file.replace(/\W/g, '-')
const markdown = [
  '# DS-Bot 本地代理测试声明索引',
  '',
  `基线：[DS-Bot ${version} · ${revision.slice(0, 9)}](${base}/package.json#L66-L69)。扫描 ${files.length} 个测试文件，收录 ${included.length} 个文件中的 ${rows.length} 处声明（含 ${nested} 处子测试、${dynamic} 处动态题名，两类可重叠）。`,
  '',
  '**这不是通过率。** 这里只定位上游断言，不执行上游代码，也不推断插件实现等价。循环内的声明只计一次；含平台跳过、其他内核、群聊、多账号、配额与客户端场景，不代表本插件全部支持。',
  '',
  '## 人工核对的断言示例（基线 e818174f1）',
  '',
  `- [Codex 同批次结束](${sourceLink('local-agents', 2862)})：上游断言结束后不可 steer；[本地管道测试](../../test/codex-driver-parity.test.ts#L139)检查 steer 返回 false 且没有发出 turn/steer。`,
  `- [Claude 交互请求](${sourceLink('claude-ask-user-question', 287)})：上游有、无 MCP 均不可弹权限卡；[本地现有场景](../../test/claude-code-protocol.test.ts#L112)验证启用 MCP 时不出审批且引导改用桥接提问，仅这一例不足以覆盖无 MCP 分支。`,
  `- [MCP 请求体超时](${sourceLink('local-agents-mcp-body-cap', 236)})：上游对分块请求同时断言 408、连接关闭、结构化错误及耗时；[本地对应场景](../../test/mcp-server.test.ts#L455)对带 Content-Length 的停滞请求断言 408，验证范围并不相同。`,
  '',
  '## 收录规则与边界',
  '',
  '按上游 npm 脚本限定 `test/*.test.js`、`test/browser/*.test.js`。TypeScript AST 提取 test、it、node:test 命名别名以及 t.test 等，子例标「子」，动态标题保留源表达式并标「式」。同一声明仅进入一个组。',
  '',
  '前两组收整文件，含同文件中的非内核用例；第三组只收测试调用中有内核、路由、提问或适配器标记的候选项，可能误收。未追踪任意封装、跨模块隐式调用或运行时拼接。仅在辅助代码中引用且未命中前两组的场景可能漏收。',
  '',
  '复现：在插件根目录运行 `node --import tsx scripts/index-ds-bot.ts ../DS-Bot`，参数为干净的 DS-Bot 仓库根目录。仅重建本索引；链接固定到该次检出的提交。',
  '',
  '## 文件导航',
  '',
  '按文件名定位；数量为本索引收录的声明数。',
  '',
  ...included.map(({ file, entries }) => `- [${file}](#${anchor(file)}) · ${entries.length}`),
]

for (const [n, title] of ['本地代理及三个内核的专名套件', '直接引用 local-agents 源文件的其他套件', '其他套件中的候选声明（待判定）'].entries()) {
  const suites = included.filter(item => item.group === n)
  const count = suites.reduce((sum, item) => sum + item.entries.length, 0)
  markdown.push('', `## ${title} · ${suites.length} 文件，${count} 处`, '')
  for (const { file, entries } of suites) {
    markdown.push(`<a id="${anchor(file)}"></a>`, '', `### [${file}](${base}/test/${file}) · ${entries.length}`, '')
    for (const { title: name, line, nested, dynamic } of entries) {
      const safeName = name.replace(/\s+/g, ' ').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      markdown.push(`- [L${line}](${base}/test/${file}#L${line}) ${nested ? '子 · ' : ''}${dynamic ? '式 · ' : ''}<code>${safeName}</code>`)
    }
    markdown.push('')
  }
  process.stdout.write(`${title}: ${suites.length} / ${count}\n`)
}
const out = fileURLToPath(new URL('../docs/parity/upstream.md', import.meta.url))
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, markdown.join('\n').replace(/\n{3,}/g, '\n\n'))
process.stdout.write(`${files.length} files scanned, ${included.length} included, ${rows.length} declarations, ${nested} nested, ${dynamic} dynamic\n`)
