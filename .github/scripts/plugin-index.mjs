// 由已发布的 tag 生成 DSH 插件市场索引（format 1），输出到 stdout。
// 每个版本固定到 tag 的提交，DSH 才能在界面里点击升级。
// 用法：node .github/scripts/plugin-index.mjs owner/repo
import { execFileSync } from 'node:child_process'

const repo = process.argv[2]
if (!repo) throw new Error('缺少 owner/repo')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const url = `https://github.com/${repo}`
const versions = []
let latest = null
for (const tag of git('tag', '--list', 'v*', '--sort=-version:refname').split('\n').filter(Boolean)) {
  const commit = git('rev-parse', `${tag}^{commit}`)
  const pkg = JSON.parse(git('show', `${commit}:package.json`))
  // 没写 engines.dsh 的旧版本，索引无法判断兼容性，不列出。
  if (tag !== `v${pkg.version}` || !pkg.engines?.dsh) continue
  latest ??= { pkg, commit }
  versions.push({
    version: pkg.version,
    publishTimestamp: Number(git('show', '-s', '--format=%ct', commit)),
    source: { type: 'git', url, commit },
    engines: { dsh: pkg.engines.dsh },
  })
}
if (!latest) throw new Error('没有可以列入索引的 tag')

process.stdout.write(`${JSON.stringify({
  format: 1,
  title: 'Grok Bot Relay',
  plugins: [{
    name: latest.pkg.name,
    title: { en: 'Grok Bot Relay', zh: 'Grok Bot 中继' },
    description: {
      en: latest.pkg.description,
      zh: '在 DeepSeek Harness 里使用云端 Grok Bot：会话工作台、记忆管理和 Agent 接入。',
    },
    icon: `https://raw.githubusercontent.com/${repo}/${latest.commit}/icon.png`,
    author: repo.split('/')[0],
    homepage: url,
    repository: { url },
    versions,
  }],
}, null, 2)}\n`)
