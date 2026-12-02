import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Download,
  Feather,
  FileText,
  Folder,
  FolderPlus,
  Highlighter,
  History,
  Languages,
  Layers3,
  LoaderCircle,
  Menu,
  MessageCircle,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Square,
  WandSparkles,
  X,
} from 'lucide-react'
import { api, ApiError, download, type Task } from './api'
import {
  goals,
  type Analysis,
  type Attempt,
  type BacktranslationMaterial,
  type BacktranslationSession,
  type Draft,
  type Grade,
  type ExerciseAttempts,
  type Lesson,
  type PublicExercise,
  type LearningRecord,
  type Material,
  type MaterialFolder,
  type Revision,
  type Sentence,
  type StudyGuide,
  type Suggestion,
  type Token,
} from './contracts'
import { useAutosave } from './useAutosave'
import { StudyGuidePanel } from './StudyGuidePanel'
import { LessonPanel } from './LessonPanel'
import {
  AnnotationChoices,
  AnnotationList,
  AnnotationNote,
  annotationsFor,
  formatTokenSpan,
  posNames,
  type Annotation,
  type Layer,
  type StructureLayer,
} from './SentenceAnnotations'

type Page = 'materials' | 'practice' | 'writing' | 'records'
type Status = {
  mode: string
  model: string
  simulated: boolean
  example: { title: string; text: string }
}
type Summary = Omit<Material, 'sentences' | 'text'> & {
  sentenceCount: number
  analyzedCount: number
}
type MaterialInput = { title: string; text: string; source: string; folderId?: string | null }
type MaterialSort = 'recent' | 'title-asc' | 'title-desc'
const materialTitleCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
type DraftData = {
  draft: Draft
  revisions: Revision[]
  suggestions: Suggestion[]
  continuations: Continuation[]
}
type Continuation = { id: string; revisionId: string; candidates: string[]; simulated: boolean }
interface Services {
  active: Task | null
  refresh: number
  bump(): void
  notify(text: string): void
  action(fn: () => Promise<unknown>): void
  run(path: string, body: unknown): Promise<Task>
  watch(task: Task): Promise<Task>
}
const ServiceContext = createContext<Services>(null!)
const useServices = () => useContext(ServiceContext)
const date = (value: string) =>
  new Date(value).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
const wordCount = (value: string) => (value.trim() ? value.trim().split(/\s+/).length : 0)
function useRemote<T>(path: string | null, progress?: number) {
  const { refresh } = useServices()
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState('')
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    setError('')
    void api<T>(path, 'GET', undefined, controller.signal)
      .then(setData)
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : '加载失败。')
      })
    return () => controller.abort()
  }, [path, refresh, progress])
  return { data, error }
}
function IconButton({
  label,
  children,
  onClick,
  disabled,
}: {
  label: string
  children: ReactNode
  onClick(): void
  disabled?: boolean
}) {
  return (
    <button
      className="icon-button"
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  )
}
function Empty({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode
  title: string
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <span className="empty-icon">{icon}</span>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  )
}
function Loading({ error }: { error?: string }) {
  return (
    <div className="loading" role={error ? 'alert' : 'status'}>
      {error ? <CircleHelp size={20} /> : <LoaderCircle className="spin" size={20} />}
      {error || '正在加载你的学习空间…'}
    </div>
  )
}
function Modal({
  title,
  children,
  onClose,
}: {
  title: string
  children: ReactNode
  onClose(): void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose()
      }}
    >
      <div className="modal-heading">
        <h2>{title}</h2>
        <IconButton label="关闭" onClick={onClose}>
          <X size={20} />
        </IconButton>
      </div>
      {children}
    </dialog>
  )
}

export default function App() {
  const [page, setPage] = useState<Page>(() => {
    const saved = localStorage.getItem('english-page')
    return saved && ['materials', 'practice', 'writing', 'records'].includes(saved)
      ? (saved as Page)
      : 'materials'
  })
  const [materialId, setMaterialId] = useState(
    () => localStorage.getItem('english-material-id') ?? '',
  )
  const [practiceMaterialId, setPracticeMaterialId] = useState(
    () => localStorage.getItem('english-practice-material-id') ?? '',
  )
  const [practiceSentenceId, setPracticeSentenceId] = useState(
    () => localStorage.getItem('english-practice-sentence-id') ?? '',
  )
  const [status, setStatus] = useState<Status | null>(null),
    [materials, setMaterials] = useState<Summary[]>([])
  const [folders, setFolders] = useState<MaterialFolder[]>([])
  const [folderSelection, setFolderSelection] = useState(
    () => localStorage.getItem('english-material-folder') ?? 'all',
  )
  const selectedFolder = folders.find((folder) => folder.id === folderSelection)
  const folderFilter =
    selectedFolder?.id ?? (folderSelection === 'uncategorized' ? folderSelection : 'all')
  const [refresh, setRefresh] = useState(0),
    [active, setActive] = useState<Task | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [importing, setImporting] = useState(false)
  const [settings, setSettings] = useState(false),
    [sidebar, setSidebar] = useState(false),
    [search, setSearch] = useState('')
  const busy = useRef(false),
    mounted = useRef(true)
  const bump = useCallback(() => setRefresh((value) => value + 1), [])
  const notify = useCallback((text: string) => setNotice(text), [])
  const action = useCallback((fn: () => Promise<unknown>) => {
    setError('')
    void fn().catch((cause) =>
      setError(cause instanceof Error ? cause.message : '操作未完成，请重试。'),
    )
  }, [])
  const follow = useCallback(
    async (task: Task) => {
      let current = task
      let failures = 0
      try {
        while (mounted.current && ['queued', 'running'].includes(current.status)) {
          setActive(current)
          const wait = failures ? Math.min(1000 * 2 ** (failures - 1), 8000) : 500
          await new Promise((resolve) => setTimeout(resolve, wait))
          if (!mounted.current) break
          try {
            const response = await api<{ task: Task }>(
              '/jobs/' + task.id,
              'GET',
              undefined,
              AbortSignal.timeout(8000),
            )
            current = response.task
            failures = 0
            setReconnecting(false)
          } catch (cause) {
            if (cause instanceof ApiError && cause.status < 500 && cause.status !== 429) throw cause
            failures = Math.min(failures + 1, 4)
            setReconnecting(true)
          }
        }
      } finally {
        if (mounted.current) {
          setActive(null)
          setReconnecting(false)
          bump()
        }
      }
      if (current.status === 'failed') throw new Error(current.error || '任务失败，请重试。')
      if (current.status === 'cancelled') throw new Error('任务已停止，已经完成的内容已保留。')
      if (current.status === 'partial') {
        const failures = current.result?.errors
        const studyGuideError = current.result?.studyGuideError
        const lessonError = current.result?.lessonError
        if (typeof lessonError === 'string') {
          setError('全文解析和导学已保存。' + lessonError + ' 可以点击「生成本课作业」再试。')
        } else if (typeof studyGuideError === 'string') {
          setError('全文解析已保存。' + studyGuideError + ' 可以点击「生成导学」再试。')
        } else {
          const message = Array.isArray(failures) ? failures[0]?.message : undefined
          const count = Array.isArray(failures) ? failures.length : 0
          setError(
            (count ? `${count} 句暂未解析成功。` : '部分句子暂未解析成功。') +
              (typeof message === 'string' ? message : '') +
              ' 再次解析可继续处理。',
          )
        }
      }
      return current
    },
    [bump],
  )
  const run = useCallback(
    async (path: string, body: unknown) => {
      if (busy.current) throw new Error('请等待当前任务完成，或先停止它。')
      busy.current = true
      try {
        const { task } = await api<{ task: Task }>(path, 'POST', body)
        return await follow(task)
      } finally {
        busy.current = false
      }
    },
    [follow],
  )
  const watch = useCallback(
    async (task: Task) => {
      if (busy.current) throw new Error('请等待当前任务完成，或先停止它。')
      busy.current = true
      try {
        return await follow(task)
      } finally {
        busy.current = false
      }
    },
    [follow],
  )
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    void Promise.all([
      api<Status>('/status', 'GET', undefined, controller.signal),
      api<{ materials: Summary[]; folders: MaterialFolder[] }>(
        '/materials',
        'GET',
        undefined,
        controller.signal,
      ),
    ])
      .then(([nextStatus, data]) => {
        setStatus(nextStatus)
        setMaterials(data.materials)
        setFolders(data.folders ?? [])
        if (materialId && !data.materials.some((item) => item.id === materialId)) setMaterialId('')
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : '无法连接后端。')
      })
    return () => controller.abort()
  }, [refresh, materialId])
  useEffect(() => {
    void api<{ tasks: Task[] }>('/jobs')
      .then(({ tasks }) => {
        const task = tasks.find((item) => ['queued', 'running'].includes(item.status))
        if (task && !busy.current) {
          busy.current = true
          void follow(task)
            .catch((cause) => setError(cause instanceof Error ? cause.message : '任务未完成。'))
            .finally(() => {
              busy.current = false
            })
        }
      })
      .catch(() => {})
  }, [follow])
  useEffect(() => {
    localStorage.setItem('english-material-id', materialId)
  }, [materialId])
  useEffect(() => {
    localStorage.setItem('english-material-folder', folderSelection)
  }, [folderSelection])
  useEffect(() => {
    localStorage.setItem('english-practice-material-id', practiceMaterialId)
    localStorage.setItem('english-practice-sentence-id', practiceSentenceId)
  }, [practiceMaterialId, practiceSentenceId])
  useEffect(() => {
    localStorage.setItem('english-page', page)
  }, [page])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 4000)
    return () => clearTimeout(id)
  }, [notice])
  const openMaterial = (id: string) => {
    setMaterialId(id)
    setPage('materials')
    setSidebar(false)
  }
  const openTraining = (id: string, sentenceId = '') => {
    setPracticeMaterialId(id)
    setPracticeSentenceId(sentenceId)
    setPage('practice')
    setSidebar(false)
  }
  const importMaterial = async (input: MaterialInput) => {
    const { material } = await api<{ material: Material }>('/materials', 'POST', input)
    setImporting(false)
    openMaterial(material.id)
    bump()
    notify('材料已保存，可以开始解析。')
  }
  const nav = [
    { id: 'materials' as const, label: '学习材料', icon: <BookOpen size={20} /> },
    { id: 'practice' as const, label: '回译训练', icon: <Languages size={20} /> },
    { id: 'writing' as const, label: '写作与修改', icon: <Feather size={20} /> },
    { id: 'records' as const, label: '学习记录', icon: <History size={20} /> },
  ]
  return (
    <ServiceContext.Provider value={{ active, refresh, bump, notify, action, run, watch }}>
      <div className={'app-shell' + (sidebar ? ' sidebar-open' : '')}>
        {sidebar && (
          <button
            className="sidebar-overlay"
            aria-label="收起导航"
            onClick={() => setSidebar(false)}
          />
        )}
        <aside className="sidebar">
          <button
            className="brand"
            onClick={() => {
              setPage('materials')
              setMaterialId('')
            }}
          >
            <span className="brand-mark">句</span>
            <span>
              句间<small>BETWEEN THE LINES</small>
            </span>
          </button>
          <p className="sidebar-label">我的学习空间</p>
          <nav aria-label="主要导航">
            {nav.map((item) => (
              <button
                key={item.id}
                className={page === item.id ? 'nav-item selected' : 'nav-item'}
                onClick={() => {
                  setPage(item.id)
                  if (item.id === 'materials') setMaterialId('')
                  setSidebar(false)
                }}
              >
                {item.icon}
                <span>{item.label}</span>
                {page === item.id && <span className="nav-mark" />}
              </button>
            ))}
          </nav>
          <div className="sidebar-divider" />
          <div className="sidebar-label row between">
            <span>最近的材料</span>
            <IconButton label="新建材料" onClick={() => setImporting(true)}>
              <Plus size={16} />
            </IconButton>
          </div>
          <label className="sidebar-search">
            <Search size={15} />
            <input
              aria-label="搜索材料"
              placeholder="查找材料…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="recent-list">
            {materials
              .filter(
                (item) => !item.archived && item.title.toLowerCase().includes(search.toLowerCase()),
              )
              .slice(0, 8)
              .map((item) => (
                <button
                  key={item.id}
                  className={
                    page === 'materials' && materialId === item.id ? 'recent active' : 'recent'
                  }
                  onClick={() => openMaterial(item.id)}
                >
                  <FileText size={16} />
                  <span>{item.title}</span>
                </button>
              ))}
            {!materials.length && <p className="sidebar-note">把想学的英文留在这里。</p>}
          </div>
          <div className="sidebar-bottom">
            <div className="personal">
              <span className="avatar">J</span>
              <span>
                个人学习空间
                <small>{status?.simulated ? '离线演示模式' : '属于自己的学习节奏'}</small>
              </span>
            </div>
            <button className="nav-item" onClick={() => setSettings(true)}>
              <Settings2 size={19} />
              连接与设置
            </button>
          </div>
        </aside>
        <div className="app-main">
          <header className="topbar">
            <div className="row">
              <span className="mobile-only">
                <IconButton label="展开导航" onClick={() => setSidebar(true)}>
                  <Menu size={21} />
                </IconButton>
              </span>
              <span className="breadcrumb">
                我的空间 <ChevronRight size={14} /> {nav.find((item) => item.id === page)?.label}
              </span>
            </div>
            <div className="row">
              <span
                className={'connection ' + (status?.simulated ? 'demo' : status ? 'online' : '')}
              >
                <i />
                {status ? (status.simulated ? '离线演示' : status.model) : '连接中'}
              </span>
              <IconButton label="连接设置" onClick={() => setSettings(true)}>
                <Settings2 size={18} />
              </IconButton>
            </div>
          </header>
          {status?.simulated && (
            <div className="demo-banner">
              <CircleHelp size={15} />
              当前为离线演示，解析和评分是示例结果，不用于判断真实英语能力。
            </div>
          )}
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <div className="row">
                <button onClick={bump}>{status ? '刷新状态' : '重试连接'}</button>
                <IconButton label="关闭错误" onClick={() => setError('')}>
                  <X size={16} />
                </IconButton>
              </div>
            </div>
          )}
          {active && (
            <div className="task-banner" role="status">
              <LoaderCircle className="spin" size={17} />
              <div>
                <strong>
                  {reconnecting ? '进度连接中断，正在重连…' : active.message || '任务已加入队列'}
                </strong>
                <span>
                  {active.progress} / {active.total} · 完成的内容会自动保存
                </span>
              </div>
              <progress value={active.progress} max={Math.max(active.total, 1)} />
              <button
                className="text-button"
                onClick={() =>
                  action(async () => {
                    await api('/jobs/' + active.id + '/cancel', 'POST')
                  })
                }
              >
                <Square size={13} />
                停止
              </button>
            </div>
          )}
          <main>
            {page === 'materials' &&
              (materialId ? (
                <MaterialWorkspace
                  key={materialId}
                  id={materialId}
                  folders={folders}
                  onBack={() => setMaterialId('')}
                  onTraining={openTraining}
                />
              ) : (
                <Library
                  materials={materials}
                  folders={folders}
                  folderFilter={folderFilter}
                  selectedFolder={selectedFolder}
                  onSelectFolder={setFolderSelection}
                  onOpen={openMaterial}
                  onImport={() => setImporting(true)}
                  onExample={() =>
                    action(() =>
                      importMaterial({
                        ...status!.example,
                        source: '示例材料',
                        folderId: selectedFolder?.id,
                      }),
                    )
                  }
                  hasExample={!!status}
                />
              ))}
            {page === 'practice' && (
              <Backtranslation
                materials={materials}
                materialId={practiceMaterialId}
                sentenceId={practiceSentenceId}
                onSelectSentence={setPracticeSentenceId}
                onSelectMaterial={openTraining}
                onOpenMaterial={openMaterial}
                onMaterials={() => {
                  setPage('materials')
                  setMaterialId('')
                }}
              />
            )}
            {page === 'writing' && <Writing />}
            {page === 'records' && <Records />}
          </main>
        </div>
        {notice && (
          <div className="toast" role="status">
            <CheckCircle2 size={18} />
            {notice}
          </div>
        )}
        {importing && (
          <ImportModal
            folders={folders}
            initialFolderId={selectedFolder?.id ?? ''}
            onClose={() => setImporting(false)}
            onSubmit={importMaterial}
          />
        )}
        {settings && (
          <SettingsModal
            status={status}
            onClose={() => setSettings(false)}
            onSave={() => {
              setSettings(false)
              setError('')
              bump()
            }}
          />
        )}
      </div>
    </ServiceContext.Provider>
  )
}

function Library({
  materials,
  folders,
  folderFilter,
  selectedFolder,
  onSelectFolder,
  onOpen,
  onImport,
  onExample,
  hasExample,
}: {
  materials: Summary[]
  folders: MaterialFolder[]
  folderFilter: string
  selectedFolder?: MaterialFolder
  onSelectFolder(id: string): void
  onOpen(id: string): void
  onImport(): void
  onExample(): void
  hasExample: boolean
}) {
  const { bump, notify } = useServices()
  const [folderDialog, setFolderDialog] = useState<'new' | MaterialFolder | null>(null)
  const [materialSort, setMaterialSort] = useState<MaterialSort>(() => {
    const saved = localStorage.getItem('english-material-sort')
    return saved === 'title-asc' || saved === 'title-desc' ? saved : 'recent'
  })
  useEffect(() => {
    localStorage.setItem('english-material-sort', materialSort)
  }, [materialSort])
  const available = materials.filter((item) => !item.archived)
  const counts = new Map<string, number>()
  for (const material of available) {
    const key = material.folderId ?? 'uncategorized'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const items =
    folderFilter === 'all'
      ? available
      : available.filter((item) => (item.folderId ?? 'uncategorized') === folderFilter)
  if (materialSort !== 'recent') {
    const direction = materialSort === 'title-asc' ? 1 : -1
    items.sort((a, b) => direction * materialTitleCollator.compare(a.title, b.title))
  }
  const folderNames = new Map(folders.map(({ id, name }) => [id, name]))
  return (
    <div className="page library-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">A LITTLE, EVERY DAY</span>
          <h1>从一句英文开始。</h1>
          <p>看清语言的结构，再把它变成自己的表达。</p>
        </div>
        <button className="primary" onClick={onImport}>
          <Plus size={18} />
          添加学习材料
        </button>
      </div>
      <div className="welcome-panel">
        <div>
          <span className="pill">你的文字学习工作台</span>
          <h2>
            读懂结构，
            <br />
            也练习如何表达。
          </h2>
          <p>带来一段你真正感兴趣的英文。先拆解句子，再通过回译和修改练习自己的表达。</p>
          <button className="secondary" onClick={onExample} disabled={!hasExample}>
            <Sparkles size={17} />
            使用示例材料
          </button>
        </div>
        <div className="sample-paper">
          <span className="paper-kicker">A CLOSER LOOK</span>
          <p>
            The article <mark>that you shared</mark>
            <br />
            explains <u>why sleep matters.</u>
          </p>
          <div className="paper-annotation">
            <span className="annotation-line" />
            <span>
              <strong>关系从句</strong>
              <small>补充说明是哪一篇文章</small>
            </span>
          </div>
          <div className="paper-bottom">
            <span>理解</span>
            <i />
            <span>尝试</span>
            <i />
            <span>再次使用</span>
          </div>
        </div>
      </div>
      <div className="section-heading material-list-heading">
        <h2>
          学习材料 <span>{items.length}</span>
        </h2>
        <label className="material-sort">
          <span>材料排序</span>
          <select
            value={materialSort}
            onChange={(event) => setMaterialSort(event.target.value as MaterialSort)}
          >
            <option value="recent">最近更新</option>
            <option value="title-asc">题目升序（A–Z）</option>
            <option value="title-desc">题目降序（Z–A）</option>
          </select>
        </label>
      </div>
      <div className="material-folders">
        <label className="material-folder-filter">
          <Folder size={17} aria-hidden="true" />
          <span>按目录查看</span>
          <select value={folderFilter} onChange={(event) => onSelectFolder(event.target.value)}>
            <option value="all">全部材料 ({available.length})</option>
            <option value="uncategorized">未归类 ({counts.get('uncategorized') ?? 0})</option>
            {folders.map((folder) => (
              <option value={folder.id} key={folder.id}>
                {folder.name} ({counts.get(folder.id) ?? 0})
              </option>
            ))}
          </select>
        </label>
        <div className="row material-folder-actions">
          <button className="secondary" onClick={() => setFolderDialog('new')}>
            <FolderPlus size={16} />
            新建目录
          </button>
          {selectedFolder && (
            <button className="text-button" onClick={() => setFolderDialog(selectedFolder)}>
              管理目录
            </button>
          )}
        </div>
      </div>
      {items.length ? (
        <div className="material-grid">
          {items.map((item) => (
            <button className="material-card" key={item.id} onClick={() => onOpen(item.id)}>
              <div className="row between">
                <span className="document-icon">
                  <FileText size={21} />
                </span>
                <span className="small muted">{date(item.createdAt)}</span>
              </div>
              <h3>{item.title}</h3>
              <p>
                {item.sentenceCount} 个句子 · 已解析 {item.analyzedCount} 句
              </p>
              <div className="card-progress">
                <span style={{ width: (item.analyzedCount / item.sentenceCount) * 100 + '%' }} />
              </div>
              <div className="row between card-footer">
                <span>{item.folderId ? folderNames.get(item.folderId) : '未归类'}</span>
                <BookOpen size={16} />
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="empty-materials">
          <FileText size={24} />
          <div>
            <h3>{folderFilter === 'all' ? '这里会留下你的学习轨迹' : '这里还没有学习材料'}</h3>
            <p>
              {folderFilter === 'all'
                ? '添加自己的材料，或者先用示例体验一次完整学习。'
                : '可以添加新材料，或在已有材料中选择「移动目录」。'}
            </p>
          </div>
        </div>
      )}
      {folderDialog && (
        <MaterialFolderModal
          folder={folderDialog === 'new' ? undefined : folderDialog}
          onClose={() => setFolderDialog(null)}
          onSaved={(folder) => {
            onSelectFolder(folder.id)
            bump()
            setFolderDialog(null)
            notify(folderDialog === 'new' ? '目录已新建。' : '目录名称已更新。')
          }}
          onDeleted={(movedCount) => {
            onSelectFolder('uncategorized')
            bump()
            setFolderDialog(null)
            notify(movedCount ? `目录已删除，${movedCount} 份材料已移至未归类。` : '目录已删除。')
          }}
        />
      )}
    </div>
  )
}
function MaterialFolderField({
  folders,
  value,
  onChange,
}: {
  folders: MaterialFolder[]
  value: string
  onChange(value: string): void
}) {
  return (
    <label className="field">
      所属目录
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">未归类</option>
        {folders.map((folder) => (
          <option key={folder.id} value={folder.id}>
            {folder.name}
          </option>
        ))}
      </select>
    </label>
  )
}

function MaterialFolderModal({
  folder,
  onClose,
  onSaved,
  onDeleted,
}: {
  folder?: MaterialFolder
  onClose(): void
  onSaved(folder: MaterialFolder): void
  onDeleted(movedCount: number): void
}) {
  const [name, setName] = useState(folder?.name ?? '')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const path = folder ? '/material-folders/' + folder.id : '/material-folders'
  const save = async () => {
    setSaving(true)
    setError('')
    try {
      if (confirmDelete) {
        const { movedCount } = await api<{ movedCount: number }>(path, 'DELETE')
        onDeleted(movedCount)
      } else {
        const result = await api<{ folder: MaterialFolder }>(path, folder ? 'PATCH' : 'POST', {
          name,
        })
        onSaved(result.folder)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '目录未能保存，请重试。')
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal title={confirmDelete ? '删除目录' : folder ? '管理目录' : '新建目录'} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        {confirmDelete ? (
          <p className="modal-intro">
            「{folder?.name}」中的材料会移至「未归类」，原文和学习记录会保留。
          </p>
        ) : (
          <label className="field">
            目录名称
            <input
              value={name}
              maxLength={50}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        )}
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          {folder && !confirmDelete && (
            <button
              className="text-button folder-delete"
              type="button"
              disabled={saving}
              onClick={() => {
                setError('')
                setConfirmDelete(true)
              }}
            >
              删除目录
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={saving}
            onClick={() => {
              if (confirmDelete) {
                setError('')
                setConfirmDelete(false)
              } else onClose()
            }}
          >
            取消
          </button>
          <button
            className={'primary' + (confirmDelete ? ' folder-delete-confirm' : '')}
            disabled={saving || (!confirmDelete && (!name.trim() || name.trim() === folder?.name))}
          >
            {confirmDelete ? '确认删除' : '保存目录'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function MoveMaterialModal({
  material,
  folders,
  onClose,
  onSaved,
}: {
  material: Material
  folders: MaterialFolder[]
  onClose(): void
  onSaved(): void
}) {
  const initialFolderId = material.folderId ?? ''
  const [folderId, setFolderId] = useState(initialFolderId)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const move = async () => {
    setSaving(true)
    setError('')
    try {
      await api('/materials/' + material.id, 'PATCH', {
        expectedVersionId: material.versionId,
        folderId: folderId || null,
      })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '材料未能移动，请重试。')
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal title="移动目录" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void move()
        }}
      >
        <MaterialFolderField folders={folders} value={folderId} onChange={setFolderId} />
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button className="secondary" type="button" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="primary" disabled={saving || folderId === initialFolderId}>
            保存分类
          </button>
        </div>
      </form>
    </Modal>
  )
}

function ImportModal({
  folders,
  initialFolderId,
  onClose,
  onSubmit,
}: {
  folders: MaterialFolder[]
  initialFolderId: string
  onClose(): void
  onSubmit(input: MaterialInput): Promise<void>
}) {
  const { action } = useServices()
  const [title, setTitle] = useState(''),
    [text, setText] = useState(''),
    [source, setSource] = useState(''),
    [folderId, setFolderId] = useState(initialFolderId),
    [saving, setSaving] = useState(false)
  return (
    <Modal title="添加学习材料" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setSaving(true)
          action(async () => {
            try {
              await onSubmit({ title, text, source, folderId: folderId || null })
            } finally {
              setSaving(false)
            }
          })
        }}
      >
        <p className="muted modal-intro">文章、段落或一句话，都可以成为学习的起点。</p>
        <label className="field">
          材料标题
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={150}
            required
            placeholder="给这段文字起个名字"
          />
        </label>
        <MaterialFolderField folders={folders} value={folderId} onChange={setFolderId} />
        <label className="field">
          英文原文
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={12000}
            rows={10}
            required
            placeholder="把想学的英文粘贴到这里…"
          />
        </label>
        <div className="row between small muted">
          <span>支持最多 80 句、12,000 字符</span>
          <span>{wordCount(text)} 词</span>
        </div>
        <label className="field">
          来源 <span className="muted">选填</span>
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            maxLength={1000}
            placeholder="来源链接或备注，仅用于记录"
          />
        </label>
        <div className="modal-actions">
          <button className="secondary" type="button" onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={saving || !title.trim() || !text.trim()}>
            {saving ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />}保存材料
          </button>
        </div>
      </form>
    </Modal>
  )
}

const layerHelp: Record<Layer, string> = {
  plain: '选择一句看解析，点英文单词查看语境用法。',
  pos: '词性说明单词在这里的类别。点词可看含义、词形和句中作用。',
  components: '句子成分说明片段在句中做什么。点击一个片段查看它的作用。',
  clauses: '点选从句，高亮它的范围和作用对象，并查看它归入哪一层结构。',
}
function MaterialWorkspace({
  id,
  folders,
  onBack,
  onTraining,
}: {
  id: string
  folders: MaterialFolder[]
  onBack(): void
  onTraining(id: string, sentenceId: string): void
}) {
  const { run, action, active, notify, bump } = useServices()
  const { data, error } = useRemote<{
    material: Material
    analyses: Analysis[]
    studyGuide: StudyGuide | null
    lesson: Lesson | null
  }>('/materials/' + id, active?.type === 'analyze' ? active.progress : undefined)
  const [moving, setMoving] = useState(false)
  const [sentenceId, setSentenceId] = useState(''),
    [tokenId, setTokenId] = useState(''),
    [layer, setLayer] = useState<Layer>('plain')
  const [tab, setTab] = useState<'structure' | 'word' | 'ask'>('structure'),
    [skeleton, setSkeleton] = useState(false),
    [translation, setTranslation] = useState(false)
  const [focus, setFocus] = useState<{ sentenceId: string; key: string } | null>(null)
  const [question, setQuestion] = useState(''),
    [explanation, setExplanation] = useState('')
  const sentence =
    data?.material.sentences.find((item) => item.id === sentenceId) ?? data?.material.sentences[0]
  const currentSentence = useRef(sentence?.id)
  currentSentence.current = sentence?.id
  const analysis = data?.analyses.find((item) => item.sentenceId === sentence?.id)
  const selectedToken = sentence?.tokens.find((token) => token.id === tokenId)
  const tokenInfo = analysis?.tokens.find((token) => token.tokenId === tokenId)
  const structureLayer = layer === 'components' ? 'components' : 'clauses'
  const structure = annotationsFor(analysis, structureLayer)
  const focusedKey = focus?.sentenceId === sentence?.id ? focus?.key : undefined
  const focused = structure.find((item) => item.key === focusedKey)
  const wordComponents = tokenInfo
    ? annotationsFor(analysis, 'components').filter((item) => item.tokenIds.includes(tokenId))
    : []
  const clauseHosts = tokenInfo
    ? annotationsFor(analysis, 'clauses').filter((item) => item.hostTokenIds.includes(tokenId))
    : []
  const wordHosts = clauseHosts.length
    ? clauseHosts
    : tokenInfo
      ? annotationsFor(analysis, 'components').filter((item) => item.hostTokenIds.includes(tokenId))
      : []
  useEffect(() => {
    setExplanation('')
    setTranslation(false)
  }, [sentence?.id])
  if (!data) return <Loading error={error} />
  const { material, studyGuide, lesson } = data
  const folderName = folders.find((folder) => folder.id === material.folderId)?.name ?? '未归类'
  const allAnalyzed = data.analyses.length === material.sentences.length
  const lessonReady = allAnalyzed && !!studyGuide && !!lesson
  const selectSentence = (id: string) => {
    setSentenceId(id)
    setTokenId('')
    setFocus(null)
    setTab('structure')
  }
  const selectAnnotation = (sentenceId: string, mode: StructureLayer, item: Annotation) => {
    setSentenceId(sentenceId)
    setLayer(mode)
    setFocus({ sentenceId, key: item.key })
    setTokenId('')
    setSkeleton(false)
    setTab('structure')
  }
  const showGuideSentence = (number: number) => {
    const target = material.sentences[number - 1]
    if (!target) return
    selectSentence(target.id)
    document.getElementById('select-' + target.id)?.focus()
  }
  const analyze = (all = false) =>
    action(async () => {
      const task = await run('/analysis-jobs', {
        materialId: id,
        versionId: material.versionId,
        sentenceIds: all ? material.sentences.map((item) => item.id) : [sentence!.id],
        includeStudyGuide: all,
      })
      setLayer('pos')
      setFocus(null)
      if (task.status === 'succeeded') notify(all ? '全文解析和导学已保存。' : '解析结果已保存。')
    })
  return (
    <div className="workspace">
      <div className="workspace-heading">
        <div>
          <button className="back-link" onClick={onBack}>
            <ArrowLeft size={15} />
            返回材料库
          </button>
          <h1>{material.title}</h1>
          <p>
            {wordCount(material.text)} 词 <span>·</span> {material.sentences.length} 个句子{' '}
            <span>·</span> {data.analyses.length} 句已解析
          </p>
          <div className="material-folder-current">
            <Folder size={15} aria-hidden="true" />
            <span>{folderName}</span>
            {!!folders.length && (
              <button className="text-button" onClick={() => setMoving(true)}>
                移动目录
              </button>
            )}
          </div>
        </div>
        <div className="row">
          <button
            className="secondary"
            disabled={!!active || lessonReady}
            onClick={() => analyze(true)}
          >
            {lessonReady ? <Check size={16} /> : <Sparkles size={16} />}
            {lessonReady
              ? '全文已解析'
              : allAnalyzed
                ? studyGuide
                  ? '生成本课作业'
                  : '生成导学'
                : '解析全文'}
          </button>
          <button className="primary" onClick={() => onTraining(id, sentence!.id)}>
            <Languages size={17} />
            开始回译训练
          </button>
          <IconButton
            label="归档材料"
            onClick={() =>
              action(async () => {
                await api('/materials/' + id, 'PATCH', {
                  expectedVersionId: material.versionId,
                  archived: true,
                })
                bump()
                onBack()
                notify('材料已归档，学习记录仍然保留。')
              })
            }
          >
            <History size={18} />
          </IconButton>
        </div>
      </div>
      {moving && (
        <MoveMaterialModal
          material={material}
          folders={folders}
          onClose={() => setMoving(false)}
          onSaved={() => {
            setMoving(false)
            bump()
            notify('材料目录已更新。')
          }}
        />
      )}
      {studyGuide && <StudyGuidePanel guide={studyGuide} onSentence={showGuideSentence} />}
      {lesson && (
        <LessonPanel
          key={lesson.materialVersionId}
          lesson={lesson}
          onSentence={showGuideSentence}
          renderHomework={(exercise) => <LessonHomework exercise={exercise} />}
        />
      )}
      <div className="workspace-grid">
        <section className="reader">
          <div className="reader-toolbar">
            <div className="segmented" role="group" aria-label="标注层">
              {(
                [
                  { id: 'plain', label: '原文' },
                  { id: 'pos', label: '词性' },
                  { id: 'components', label: '句子成分' },
                  { id: 'clauses', label: '从句' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  className={layer === item.id ? 'selected' : ''}
                  aria-pressed={layer === item.id}
                  onClick={() => {
                    if (layer === item.id) return
                    setLayer(item.id)
                    setFocus(null)
                    setTokenId('')
                    setTab('structure')
                    if (item.id === 'components' || item.id === 'clauses') setSkeleton(false)
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <button
              className={'text-button small ' + (skeleton ? 'emphasis' : '')}
              aria-pressed={skeleton}
              onClick={() => {
                setSkeleton(!skeleton)
                setFocus(null)
                setTokenId('')
              }}
            >
              <Highlighter size={15} />
              仅看主干
            </button>
          </div>
          <div className="reader-help">
            <p>{layerHelp[layer]}</p>
            {layer === 'pos' && analysis && (
              <div className="pos-legend" aria-label="当前句的词性">
                {[...new Set(analysis.tokens.map((item) => item.pos))]
                  .filter((pos) => pos !== 'PUNCT')
                  .map((pos) => (
                    <span className={'pos-tag pos-' + pos} key={pos}>
                      {posNames[pos]}
                    </span>
                  ))}
              </div>
            )}
          </div>
          <div className="reader-body">
            {material.sentences.map((part) => {
              const selected = part.id === sentence?.id
              const parsed = selected
                ? analysis
                : data.analyses.find((item) => item.sentenceId === part.id)
              const annotations = annotationsFor(parsed, layer)
              return (
                <SentenceLine
                  key={part.id}
                  sentence={part}
                  selected={selected}
                  analysis={parsed}
                  layer={layer}
                  tokenId={tokenId}
                  annotations={annotations}
                  focused={selected ? focused : undefined}
                  skeleton={skeleton}
                  onSentence={() => selectSentence(part.id)}
                  onToken={(token, annotation) => {
                    if (annotation && (layer === 'components' || layer === 'clauses')) {
                      selectAnnotation(part.id, layer, annotation)
                    } else {
                      setSentenceId(part.id)
                      setTokenId(token.id)
                      setFocus(null)
                      setTab('word')
                    }
                  }}
                >
                  {selected && !skeleton && annotations.length > 0 && (
                    <AnnotationChoices
                      sentence={part}
                      annotations={annotations}
                      selected={focusedKey}
                      onSelect={(item) => selectAnnotation(part.id, structureLayer, item)}
                    />
                  )}
                  {selected && focused && (
                    <AnnotationNote
                      sentence={part}
                      item={focused}
                      onClear={() => {
                        document
                          .getElementById('annotation-' + part.id + '-' + focused.key)
                          ?.focus()
                        setFocus(null)
                      }}
                    />
                  )}
                  {selected && !focused && tab === 'word' && selectedToken && tokenInfo && (
                    <div className="inline-word-note">
                      <strong className="english">{selectedToken.text}</strong>
                      <span className={'pos-tag pos-' + tokenInfo.pos}>
                        {posNames[tokenInfo.pos]}
                      </span>
                      {tokenInfo.meaning && <span>{tokenInfo.meaning}</span>}
                      {wordHosts.length > 0 && (
                        <button
                          className="text-button"
                          onClick={() =>
                            selectAnnotation(
                              part.id,
                              clauseHosts.length ? 'clauses' : 'components',
                              wordHosts[0]!,
                            )
                          }
                        >
                          查看{wordHosts[0]!.label}
                        </button>
                      )}
                    </div>
                  )}
                </SentenceLine>
              )
            })}
          </div>
          {material.source && <div className="source-note">来源：{material.source}</div>}
        </section>
        <aside className="analysis-panel">
          <div className="detail-tabs">
            {(
              [
                { id: 'structure', label: '句子解析', icon: <Layers3 size={16} /> },
                { id: 'word', label: '词语用法', icon: <BookOpen size={16} /> },
                { id: 'ask', label: '继续提问', icon: <MessageCircle size={16} /> },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                className={tab === item.id ? 'selected' : ''}
                aria-pressed={tab === item.id}
                onClick={() => {
                  setTab(item.id)
                  if (item.id === 'word' && (layer === 'components' || layer === 'clauses')) {
                    setLayer('pos')
                    setFocus(null)
                  }
                }}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>
          {!analysis ? (
            <Empty icon={<Sparkles size={24} />} title="把结构看清楚">
              解析当前句子，查看每个词的作用，以及从句如何相互关联。
              <button className="primary" disabled={!!active} onClick={() => analyze(false)}>
                <Sparkles size={16} />
                解析当前句
              </button>
            </Empty>
          ) : tab === 'structure' ? (
            <div className="detail-content">
              <div className="row between">
                <span className="eyebrow">
                  SENTENCE {((sentence?.index ?? 0) + 1).toString().padStart(2, '0')}
                </span>
                <button
                  className="text-button small"
                  disabled={!!active}
                  onClick={() =>
                    action(async () => {
                      await run('/analysis-jobs', {
                        materialId: id,
                        versionId: material.versionId,
                        sentenceIds: [sentence!.id],
                        force: true,
                      })
                    })
                  }
                >
                  重新分析
                </button>
              </div>
              <h3>先抓住主干</h3>
              <p className="english skeleton-text">
                {sentence && formatTokenSpan(sentence, analysis.skeletonTokenIds)}
              </p>
              <p className="explanation-text">{analysis.explanation}</p>
              <button className="text-button small" onClick={() => setTranslation(!translation)}>
                {translation ? '收起中文释义' : '查看中文释义'}
                <ChevronDown size={14} />
              </button>
              {translation && <p className="translation">{analysis.translation}</p>}
              <div className="detail-divider" />
              {layer === 'pos' ? (
                <>
                  <h3>词性与句中作用</h3>
                  <p className="muted">
                    同一个词在不同句子中可以有不同词性。点选原文中的词查看词性和所在成分。
                  </p>
                </>
              ) : (
                sentence && (
                  <AnnotationList
                    sentence={sentence}
                    layer={structureLayer}
                    annotations={structure}
                    selected={focusedKey}
                    onSelect={(item) => selectAnnotation(sentence.id, structureLayer, item)}
                  />
                )
              )}
              {analysis.ambiguities.map((text, i) => (
                <p className="warning" key={i}>
                  {text}
                </p>
              ))}
            </div>
          ) : tab === 'word' ? (
            <div className="detail-content">
              {selectedToken && tokenInfo ? (
                <>
                  <span className="eyebrow">IN THIS SENTENCE</span>
                  <div className="word-heading">
                    <h2 className="english">{selectedToken.text}</h2>
                    <span className={'pos-tag pos-' + tokenInfo.pos}>
                      {posNames[tokenInfo.pos]}
                    </span>
                  </div>
                  <p className="word-meaning">{tokenInfo.meaning || '查看当前句子的整体结构。'}</p>
                  <dl className="word-details">
                    <div>
                      <dt>词元</dt>
                      <dd>{tokenInfo.lemma}</dd>
                    </div>
                    <div>
                      <dt>词形</dt>
                      <dd>{tokenInfo.morphology || '当前用法无额外形态说明'}</dd>
                    </div>
                  </dl>
                  {sentence && wordComponents.length > 0 && (
                    <div className="word-roles">
                      <h3>这个词所在的成分</h3>
                      {wordComponents.map((item) => (
                        <button
                          className="text-button"
                          key={item.key}
                          onClick={() => selectAnnotation(sentence.id, 'components', item)}
                        >
                          {item.label} ·{' '}
                          <span className="english">
                            {formatTokenSpan(sentence, item.tokenIds)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {sentence && wordHosts.length > 0 && (
                    <div className="word-roles">
                      <h3>指向这个词的结构</h3>
                      {wordHosts.map((item) => (
                        <button
                          className="text-button"
                          key={item.key}
                          onClick={() =>
                            selectAnnotation(
                              sentence.id,
                              clauseHosts.length ? 'clauses' : 'components',
                              item,
                            )
                          }
                        >
                          {item.label} ·{' '}
                          <span className="english">
                            {formatTokenSpan(sentence, item.tokenIds)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="detail-divider" />
                  {analysis.expressions.some((item) =>
                    item.tokenIds.includes(selectedToken.id),
                  ) && <h3>相关表达</h3>}
                  {analysis.expressions
                    .filter((item) => item.tokenIds.includes(selectedToken.id))
                    .map((item, i) => (
                      <div className="expression-card" key={i}>
                        <p className="english">
                          {sentence && formatTokenSpan(sentence, item.tokenIds)}
                        </p>
                        <p>{item.meaning}</p>
                      </div>
                    ))}
                  <button
                    className="secondary full"
                    onClick={() => {
                      setQuestion(
                        '解释 ' + selectedToken.text + ' 在这个句子中的用法，并给一个新例句。',
                      )
                      setTab('ask')
                    }}
                  >
                    <MessageCircle size={16} />
                    进一步理解这个词
                  </button>
                </>
              ) : (
                <Empty icon={<BookOpen size={23} />} title="选择一个词">
                  点击正文中的词语，查看它在这个句子里的含义与作用。
                </Empty>
              )}
            </div>
          ) : (
            <div className="detail-content">
              <h3>围绕当前句子提问</h3>
              <p className="muted">上下文和已保存的解析会一起提供给 AI。</p>
              <textarea
                className="ask-input"
                aria-label="向 AI 提问"
                rows={5}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={2000}
                placeholder="为什么这里使用关系从句？"
              />
              <button
                className="primary full"
                disabled={!!active || !question.trim()}
                onClick={() =>
                  action(async () => {
                    const askedSentenceId = sentence!.id
                    const task = await run('/explanations', {
                      materialId: id,
                      versionId: material.versionId,
                      sentenceId: sentence!.id,
                      tokenId: tokenId || undefined,
                      question,
                    })
                    if (currentSentence.current === askedSentenceId)
                      setExplanation(String(task.result?.explanation ?? ''))
                  })
                }
              >
                <MessageCircle size={16} />请 AI 解释
              </button>
              {explanation && <div className="answer-bubble">{explanation}</div>}
            </div>
          )}
        </aside>
      </div>
      {analysis && sentence && (
        <div className="reader-save-expression">
          <button
            className="text-button"
            onClick={() =>
              action(async () => {
                await api('/records', 'POST', {
                  targetId: analysis.goalIds[0] ?? 'relative',
                  note: sentence.text + '\n' + analysis.translation,
                  source: id,
                })
                notify('已加入学习记录。')
              })
            }
          >
            收藏当前句的表达
          </button>
        </div>
      )}
    </div>
  )
}
function SentenceLine({
  sentence,
  selected,
  analysis,
  layer,
  tokenId,
  annotations,
  focused,
  skeleton,
  onSentence,
  onToken,
  children,
}: {
  sentence: Sentence
  selected: boolean
  analysis?: Analysis
  layer: Layer
  tokenId: string
  annotations: Annotation[]
  focused?: Annotation
  skeleton: boolean
  onSentence(): void
  onToken(token: Token, annotation?: Annotation): void
  children: ReactNode
}) {
  const spans = [...annotations]
    .filter((item) => !item.root)
    .sort((a, b) => a.tokenIds.length - b.tokenIds.length)
  const sourceIds = new Set(focused?.tokenIds)
  const hostIds = new Set(focused?.hostTokenIds)
  const tokenDetails = new Map(analysis?.tokens.map((item) => [item.tokenId, item]))
  const skeletonIds = new Set(analysis?.skeletonTokenIds)
  let cursor = sentence.start
  let previousShown = true
  const content: ReactNode[] = []
  for (const token of sentence.tokens) {
    if (skeleton && skeletonIds.size && !skeletonIds.has(token.id)) {
      if (previousShown)
        content.push(
          <span className="ellipsis" key={'ellipsis-' + token.id}>
            {' '}
            …{' '}
          </span>,
        )
      previousShown = false
      cursor = token.end
      continue
    }
    previousShown = true
    const gap = sentence.text.slice(cursor - sentence.start, token.start - sentence.start)
    if (gap) content.push(gap)
    const info = tokenDetails.get(token.id)
    const annotation = spans.find((item) => item.tokenIds.includes(token.id))
    const classes = [
      'word-token',
      selected && layer === 'pos' && info ? 'pos-mark pos-' + info.pos : '',
      selected && annotation ? 'structure-mark ' + annotation.style : '',
      selected && tokenId === token.id ? 'chosen' : '',
      sourceIds.has(token.id) ? 'relation-highlight' : '',
      hostIds.has(token.id) ? 'relation-host' : '',
    ]
      .filter(Boolean)
      .join(' ')
    content.push(
      token.word ? (
        <button
          key={token.id}
          className={classes}
          title={annotation?.label ?? (info ? posNames[info.pos] : '点击选择词语')}
          onClick={(event) => {
            event.stopPropagation()
            onToken(token, annotation)
          }}
        >
          {token.text}
        </button>
      ) : (
        <span key={token.id} className={classes}>
          {token.text}
        </span>
      ),
    )
    cursor = token.end
  }
  return (
    <div className={'sentence-line ' + (selected ? 'selected' : '')}>
      <button
        id={'select-' + sentence.id}
        className="sentence-index"
        aria-label={'选择第 ' + (sentence.index + 1) + ' 句'}
        aria-pressed={selected}
        onClick={onSentence}
      >
        {String(sentence.index + 1).padStart(2, '0')}
      </button>
      <div className="sentence-reading">
        <div className="sentence-content english" onClick={selected ? undefined : onSentence}>
          {content}
        </div>
        {children}
      </div>
      <span
        className={'sentence-dot ' + (analysis ? 'done' : '')}
        title={analysis ? '已解析' : '待解析'}
      />
    </div>
  )
}

function Backtranslation({
  materials,
  materialId,
  sentenceId,
  onSelectSentence,
  onSelectMaterial,
  onOpenMaterial,
  onMaterials,
}: {
  materials: Summary[]
  materialId: string
  sentenceId: string
  onSelectSentence(id: string): void
  onSelectMaterial(id: string): void
  onOpenMaterial(id: string): void
  onMaterials(): void
}) {
  const { active } = useServices()
  const { data, error } = useRemote<{ material: BacktranslationMaterial }>(
    materialId ? '/materials/' + materialId + '/backtranslation' : null,
  )
  const material = data?.material.id === materialId ? data.material : null
  const selected = material?.sentences.find((part) => part.id === sentenceId)
  const firstUnreviewed =
    material?.sentences.find((part) => !part.reviewed) ?? material?.sentences[0]
  const sentence = selected ?? firstUnreviewed
  const defaultSentenceId = selected ? undefined : firstUnreviewed?.id
  useEffect(() => {
    if (defaultSentenceId) onSelectSentence(defaultSentenceId)
  }, [defaultSentenceId, onSelectSentence])
  const selection = materials.filter((item) => !item.archived)
  if (!materialId) {
    return (
      <div className="page">
        <div className="page-heading">
          <div>
            <h1>回译训练</h1>
            <p>选择一份材料，根据中文逐句写回英文，再看 AI 批注。</p>
          </div>
        </div>
        {selection.length ? (
          <div className="material-grid">
            {selection.map((item) => (
              <button
                className="material-card"
                key={item.id}
                onClick={() => onSelectMaterial(item.id)}
              >
                <span className="document-icon">
                  <Languages size={22} />
                </span>
                <h3>{item.title}</h3>
                <p>{item.sentenceCount} 句可练习</p>
              </button>
            ))}
          </div>
        ) : (
          <Empty icon={<Languages size={28} />} title="先选择一份学习材料">
            <button className="primary" onClick={onMaterials}>
              打开材料库
            </button>
          </Empty>
        )}
      </div>
    )
  }
  if (!material) {
    return (
      <div className="page">
        <button className="back-link" onClick={() => onSelectMaterial('')}>
          <ArrowLeft size={15} />
          选择其他材料
        </button>
        <Loading error={error} />
      </div>
    )
  }
  if (!sentence) return <Loading error="这份材料没有可回译的句子。" />
  const reviewed = material.sentences.filter((part) => part.reviewed).length
  const next = material.sentences[sentence.index + 1]
  return (
    <div className="page practice-page">
      <div className="page-heading">
        <div>
          <button className="back-link" onClick={() => onSelectMaterial('')}>
            <ArrowLeft size={15} />
            全部回译材料
          </button>
          <h1>{material.title}</h1>
          <p>
            回译训练 · 已批注 {reviewed} / {material.sentences.length} 句
          </p>
        </div>
        <button className="secondary" onClick={() => onOpenMaterial(material.id)}>
          <BookOpen size={16} />
          返回材料
        </button>
      </div>
      <div className="practice-layout">
        <nav className="question-list backtranslation-sentences" aria-label="选择回译句子">
          {material.sentences.map((part) => (
            <button
              key={part.id}
              className={'question-item ' + (part.id === sentence.id ? 'selected' : '')}
              aria-current={part.id === sentence.id ? 'step' : undefined}
              disabled={!!active}
              onClick={() => onSelectSentence(part.id)}
            >
              <span>{part.reviewed ? <Check size={16} /> : <FileText size={16} />}</span>
              <div>
                <strong>第 {part.index + 1} 句</strong>
                <small>{part.reviewed ? '已有批注' : part.ready ? '可继续作答' : '待开始'}</small>
              </div>
            </button>
          ))}
        </nav>
        <section className="question-main">
          <BacktranslationSentence
            key={sentence.id}
            path={'/materials/' + material.id + '/backtranslation/' + sentence.id}
            onNext={next ? () => onSelectSentence(next.id) : undefined}
          />
        </section>
      </div>
    </div>
  )
}

function BacktranslationSentence({ path, onNext }: { path: string; onNext?: () => void }) {
  const { action, active, run, bump } = useServices()
  const { data, error } = useRemote<{ session: BacktranslationSession | null }>(path)
  if (!data) return <Loading error={error} />
  const { session } = data
  if (!session) {
    return (
      <div className="question-card backtranslation-start">
        <h2>开始这一句的回译</h2>
        <p>AI 会给出中文意思和一个简短提示。根据中文写出你的英文表达。</p>
        <button className="primary" disabled={!!active} onClick={() => action(() => run(path, {}))}>
          <Sparkles size={16} />
          获取 AI 引导
        </button>
      </div>
    )
  }
  const [attempt, ...earlier] = session.attempts
  if (!attempt) {
    return (
      <button
        className="primary"
        onClick={() =>
          action(async () => {
            await api('/exercises/' + session.exercise.id + '/attempts', 'POST')
            bump()
          })
        }
      >
        开始作答
      </button>
    )
  }
  return (
    <AttemptEditor
      key={attempt.id}
      exercise={session.exercise}
      initial={attempt}
      earlier={earlier}
      grades={session.grades}
      onNext={onNext}
    />
  )
}

function LessonHomework({ exercise }: { exercise: PublicExercise }) {
  const { action, active, bump } = useServices()
  const { data, error } = useRemote<ExerciseAttempts>(
    '/materials/' + exercise.materialId + '/lesson/' + exercise.id,
  )
  if (!data) return <Loading error={error} />
  const [attempt, ...earlier] = data.attempts
  if (!attempt)
    return (
      <div className="lesson-start">
        <p>{exercise.prompt}</p>
        {exercise.frame && <p className="reference-box english">{exercise.frame}</p>}
        <button
          className="primary"
          disabled={!!active}
          onClick={() =>
            action(async () => {
              await api('/exercises/' + exercise.id + '/attempts', 'POST')
              bump()
            })
          }
        >
          开始作答
        </button>
      </div>
    )
  return (
    <AttemptEditor
      key={attempt.id}
      exercise={exercise}
      initial={attempt}
      earlier={earlier}
      grades={data.grades}
    />
  )
}

function AttemptEditor({
  exercise,
  initial,
  earlier,
  grades,
  onNext,
}: {
  exercise: PublicExercise
  initial: Attempt
  earlier: Attempt[]
  grades: Grade[]
  onNext?: () => void
}) {
  const { action, run, watch, active, bump } = useServices()
  const isHomework = !!exercise.lessonTask
  const [submitted, setSubmitted] = useState(initial.submitted)
  const [submitting, setSubmitting] = useState(false)
  const [source, setSource] = useState('')
  const grade = grades.find((item) => item.attemptId === initial.id)
  const previous = earlier.find((attempt) => attempt.id === initial.parentId)
  const previousGrade = grades.find((item) => item.attemptId === previous?.id)
  const editor = useAutosave(
    initial,
    (doc) => doc.answer,
    async (doc, answer) =>
      (
        await api<{ attempt: Attempt }>('/attempts/' + doc.id, 'PATCH', {
          answer,
          expectedRevision: doc.revision,
        })
      ).attempt,
    'english-answer-' + initial.id,
    !submitted,
  )
  const submit = () => {
    setSubmitting(true)
    action(async () => {
      try {
        const saved = await editor.flush()
        const { task } = await api<{ task: Task }>('/attempts/' + saved.id + '/submit', 'POST', {
          expectedRevision: saved.revision,
        })
        setSubmitted(true)
        editor.replace({ ...saved, submitted: true })
        await watch(task)
      } finally {
        setSubmitting(false)
      }
    })
  }
  return (
    <>
      <section className="question-card backtranslation-editor">
        <h2>{exercise.instruction}</h2>
        <p className="question-prompt">{exercise.prompt}</p>
        {exercise.frame && <p className="reference-box english">{exercise.frame}</p>}
        {exercise.guidance && (
          <div className="hint-box">
            <CircleHelp size={18} aria-hidden="true" />
            <div>
              <strong>AI 引导</strong>
              <p>{exercise.guidance}</p>
            </div>
          </div>
        )}
        <label className="answer-label" htmlFor={'answer-' + initial.id}>
          {isHomework ? '你的英文作答' : '你的英文回译'}
        </label>
        <textarea
          id={'answer-' + initial.id}
          className="answer-editor english"
          rows={5}
          maxLength={3000}
          placeholder={isHomework ? 'Write your sentence here…' : 'Write your translation here…'}
          value={editor.text}
          disabled={submitted || submitting}
          onChange={(event) => editor.setText(event.target.value)}
        />
        <div className="row between editor-meta">
          <span className={editor.error ? 'save-error' : 'muted'}>
            {editor.error ||
              (submitted ? '已提交' : editor.status === 'saving' ? '正在保存…' : '草稿自动保存')}
          </span>
          <span>{wordCount(editor.text)} 词</span>
        </div>
        <div className="question-actions backtranslation-actions">
          {!submitted && (
            <button
              className="primary"
              disabled={!!active || submitting || !editor.text.trim()}
              onClick={submit}
            >
              <Sparkles size={17} />
              {initial.parentId ? '提交修改稿' : isHomework ? '提交作业' : '提交回译'}
            </button>
          )}
          {isHomework && !submitted && previousGrade?.revisedText && (
            <button
              className="secondary"
              disabled={submitting}
              onClick={() => editor.setText(previousGrade.revisedText)}
            >
              采用 AI 建议稿
            </button>
          )}
          {submitted && grade && (
            <>
              <button
                className="secondary"
                disabled={!!active}
                onClick={() =>
                  action(async () => {
                    await api('/exercises/' + exercise.id + '/attempts', 'POST', {
                      parentId: initial.id,
                    })
                    bump()
                  })
                }
              >
                <Feather size={16} />
                继续修改
              </button>
              {!isHomework && (
                <button
                  className="text-button"
                  onClick={() =>
                    action(async () => {
                      if (source) {
                        setSource('')
                        return
                      }
                      const response = await api<{ source: string }>(
                        '/attempts/' + initial.id + '/reference',
                        'POST',
                      )
                      setSource(response.source)
                    })
                  }
                >
                  {source ? '收起英文原句' : '对照英文原句'}
                </button>
              )}
              {onNext && (
                <button className="text-button" disabled={!!active} onClick={onNext}>
                  练习下一句
                </button>
              )}
            </>
          )}
          {submitted && !grade && (
            <button
              className="secondary"
              disabled={!!active || submitting}
              onClick={() => action(() => run('/attempts/' + initial.id + '/reconsider', {}))}
            >
              {active ? 'AI 正在批注…' : '重新获取批注'}
            </button>
          )}
        </div>
        {source && <p className="reference-box english">{source}</p>}
      </section>
      {grade && <AttemptFeedback grade={grade} title="AI 批注" isHomework={isHomework} />}
      {!grade && previous && previousGrade && (
        <AttemptFeedback
          grade={previousGrade}
          title="上一稿的 AI 批注"
          original={previous.answer}
          isHomework={isHomework}
        />
      )}
      {grade && earlier.some((item) => item.submitted) && (
        <details className="backtranslation-history">
          <summary>{isHomework ? '历史作答与批注' : '历史译文与批注'}</summary>
          {earlier
            .filter((item) => item.submitted)
            .map((item) => {
              const savedGrade = grades.find((result) => result.attemptId === item.id)
              return savedGrade ? (
                <AttemptFeedback
                  key={item.id}
                  grade={savedGrade}
                  title={date(item.createdAt)}
                  original={item.answer}
                  isHomework={isHomework}
                />
              ) : (
                <p key={item.id} className="english">
                  {item.answer}
                </p>
              )
            })}
        </details>
      )}
    </>
  )
}

const issueLabels = {
  meaning: '语义',
  grammar: '语法',
  collocation: '搭配',
  spelling: '拼写',
  punctuation: '标点',
  style: '润色',
}
function AttemptFeedback({
  grade,
  title,
  original,
  isHomework,
}: {
  grade: Grade
  title: string
  original?: string
  isHomework: boolean
}) {
  return (
    <section className="grade-card">
      <div className="grade-heading">
        <div>
          <h2>{title}</h2>
          <p>{grade.summary}</p>
        </div>
        {grade.qualityScore !== null && (
          <div className="quality-score">
            <strong>{grade.qualityScore}</strong>
            <span>{grade.simulated ? '演示分数' : isHomework ? '本次作业' : '本次回译'}</span>
          </div>
        )}
      </div>
      {original && <p className="reference-box english">{original}</p>}
      {isHomework && grade.targetAchievement !== null && (
        <p className="lesson-target">
          目标表达运用 <strong>{grade.targetAchievement} / 4</strong>
        </p>
      )}
      {grade.issues.map((issue, index) => (
        <div className="issue" key={index}>
          <strong>{issueLabels[issue.category]}</strong>
          {issue.quote && <code>{issue.quote}</code>}
          <p>{issue.reason}</p>
          <p>{issue.suggestion}</p>
        </div>
      ))}
      {!!grade.semanticChecks.length && (
        <ul className="backtranslation-meaning">
          {grade.semanticChecks.map((item) => (
            <li key={item.point}>
              <strong>{item.point}</strong> · {item.reason}
            </li>
          ))}
        </ul>
      )}
      {grade.revisedText && (
        <div className="reference-box">
          <strong>{isHomework ? 'AI 建议修改稿' : 'AI 优化译文'}</strong>
          <p className="english">{grade.revisedText}</p>
        </div>
      )}
      {grade.reviewReasons.map((reason, index) => (
        <p className="warning" key={index}>
          {reason}
        </p>
      ))}
    </section>
  )
}

function Writing() {
  const { data, error } = useRemote<{ drafts: Draft[] }>('/drafts')
  const { action, bump } = useServices()
  const [draftId, setDraftId] = useState(() => localStorage.getItem('english-draft-id') ?? '')
  const detail = useRemote<DraftData>(draftId ? '/drafts/' + draftId : null)
  useEffect(() => localStorage.setItem('english-draft-id', draftId), [draftId])
  const create = () =>
    action(async () => {
      const { draft } = await api<{ draft: Draft }>('/drafts', 'POST', {
        title: '我的英文练笔 · ' + new Date().toLocaleDateString('zh-CN'),
        text: '',
      })
      setDraftId(draft.id)
      bump()
    })
  if (!data) return <Loading error={error} />
  return (
    <div className="page writing-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">FIND YOUR OWN VOICE</span>
          <h1>把想法写下来。</h1>
          <p>保留自己的意思，让表达一点点变得清楚。</p>
        </div>
        <button className="primary" onClick={create}>
          <Plus size={17} />
          新建练笔
        </button>
      </div>
      {data.drafts.length > 0 && (
        <div className="draft-switcher">
          <Feather size={17} />
          <select
            aria-label="选择写作草稿"
            value={draftId}
            onChange={(e) => setDraftId(e.target.value)}
          >
            <option value="">选择一份草稿</option>
            {data.drafts.map((draft) => (
              <option key={draft.id} value={draft.id}>
                {draft.title}
              </option>
            ))}
          </select>
          <ChevronDown size={15} />
        </div>
      )}
      {draftId && detail.data?.draft.id === draftId ? (
        <WritingEditor key={draftId} data={detail.data} />
      ) : draftId && detail.error ? (
        <Loading error={detail.error} />
      ) : (
        <Empty icon={<Feather size={28} />} title="从你自己的想法开始">
          写一段观点、复述刚学的内容，或试着用上一个新结构。
          <button className="secondary" onClick={create}>
            创建第一份练笔
          </button>
        </Empty>
      )}
    </div>
  )
}
function WritingEditor({ data }: { data: DraftData }) {
  const { action, run, active, bump, notify } = useServices()
  const editor = useAutosave(
    data.draft,
    (doc) => doc.text,
    async (doc, text) =>
      (
        await api<{ draft: Draft }>('/drafts/' + doc.id, 'PATCH', {
          text,
          expectedRevisionId: doc.revisionId,
        })
      ).draft,
    'english-writing-' + data.draft.id,
  )
  const [mode, setMode] = useState<'minimal' | 'natural'>('minimal'),
    [history, setHistory] = useState(false)
  const suggestion = data.suggestions[0],
    continuation = data.continuations[0]
  const [checked, setChecked] = useState<string[]>([])
  useEffect(
    () => setChecked(suggestion?.patches.map((patch) => patch.id) ?? []),
    [suggestion?.id, suggestion?.patches],
  )
  const stale =
    suggestion?.revisionId !== editor.doc.revisionId ||
    editor.text !== editor.doc.text ||
    suggestion?.applied
  const apply = (ids: string[]) =>
    action(async () => {
      const current = await editor.flush()
      const result = await api<{ draft: Draft }>(
        '/suggestions/' + suggestion!.id + '/apply',
        'POST',
        { patchIds: ids, expectedRevisionId: current.revisionId },
      )
      editor.replace(result.draft)
      bump()
      notify('已保存修改，并保留原版本。')
    })
  return (
    <div className="writing-grid">
      <section className="writing-sheet">
        <div className="row between writing-toolbar">
          <span className="row">
            <Feather size={17} />
            自由写作
          </span>
          <button className="text-button small" onClick={() => setHistory(!history)}>
            <History size={15} />
            版本历史
          </button>
        </div>
        <textarea
          className="writing-editor english"
          aria-label="英文写作草稿"
          placeholder="A thought, a story, something you want to say…"
          value={editor.text}
          maxLength={20000}
          onChange={(e) => editor.setText(e.target.value)}
        />
        <div className="row between editor-meta">
          <span className={editor.error ? 'save-error' : 'muted'}>
            {editor.error ||
              (editor.status === 'saving' ? '正在保存…' : '已自动保存 · 修改会保留版本')}
          </span>
          <span>{wordCount(editor.text)} 词</span>
        </div>
        {history && (
          <div className="version-history">
            <h3>历史版本</h3>
            {data.revisions.slice(0, 12).map((revision) => (
              <div key={revision.id}>
                <div>
                  <strong>{new Date(revision.createdAt).toLocaleString('zh-CN')}</strong>
                  <p>{revision.text.slice(0, 100) || '空白草稿'}</p>
                </div>
                <button
                  className="text-button"
                  disabled={revision.id === editor.doc.revisionId}
                  onClick={() =>
                    action(async () => {
                      const current = await editor.flush()
                      const result = await api<{ draft: Draft }>(
                        '/drafts/' + current.id + '/restore',
                        'POST',
                        { revisionId: revision.id, expectedRevisionId: current.revisionId },
                      )
                      editor.replace(result.draft)
                      bump()
                    })
                  }
                >
                  {revision.id === editor.doc.revisionId ? '当前版本' : '恢复'}
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="writing-actions">
          <button
            className="secondary"
            disabled={!!active}
            onClick={() =>
              action(async () => {
                const current = await editor.flush()
                await run('/continuation-suggestions', {
                  draftId: current.id,
                  revisionId: current.revisionId,
                })
                bump()
              })
            }
          >
            <WandSparkles size={16} />
            帮我续写一句
          </button>
          <button
            className="primary"
            disabled={!!active || !editor.text.trim()}
            onClick={() =>
              action(async () => {
                const current = await editor.flush()
                await run('/revision-suggestions', {
                  draftId: current.id,
                  revisionId: current.revisionId,
                  mode,
                })
                bump()
              })
            }
          >
            <Sparkles size={17} />
            检查这段文字
          </button>
        </div>
      </section>
      <aside className="writing-feedback">
        <div className="detail-content">
          <div className="row">
            <span className="feature-icon">
              <Sparkles size={20} />
            </span>
            <div>
              <h3>表达助手</h3>
              <p className="small muted">建议由你选择，文字由你决定。</p>
            </div>
          </div>
          <div className="segmented review-mode">
            <button
              className={mode === 'minimal' ? 'selected' : ''}
              onClick={() => setMode('minimal')}
            >
              必要修正
            </button>
            <button
              className={mode === 'natural' ? 'selected' : ''}
              onClick={() => setMode('natural')}
            >
              自然表达
            </button>
          </div>
          {suggestion ? (
            <>
              <p className="explanation-text">{suggestion.summary}</p>
              {stale && <p className="warning">这些建议对应旧版本。请重新检查后应用。</p>}
              {suggestion.patches.length ? (
                <>
                  <div className="suggestion-list">
                    {suggestion.patches.map((patch) => (
                      <div className="patch-card" key={patch.id}>
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={checked.includes(patch.id)}
                            disabled={!!stale}
                            onChange={(e) =>
                              setChecked((current) =>
                                e.target.checked
                                  ? [...current, patch.id]
                                  : current.filter((id) => id !== patch.id),
                              )
                            }
                          />
                          <span className="small muted">
                            {patch.kind === 'correction' ? '必要修正' : '可选润色'}
                          </span>
                        </label>
                        <p className="patch-diff english">
                          <del>{patch.expected}</del>
                          <ins>{patch.replacement || '删除'}</ins>
                        </p>
                        <p>{patch.reason}</p>
                        <button
                          className="text-button"
                          disabled={!!stale || !!active}
                          onClick={() => apply([patch.id])}
                        >
                          <Check size={14} />
                          接受这项
                        </button>
                      </div>
                    ))}
                  </div>
                  <button
                    className="primary full"
                    disabled={!!stale || !!active || !checked.length}
                    onClick={() => apply(checked)}
                  >
                    <Check size={16} />
                    接受选中的修改
                  </button>
                </>
              ) : (
                <div className="positive-note">
                  <CheckCircle2 size={19} />
                  这次没有需要修改的地方。
                </div>
              )}
            </>
          ) : (
            <div className="assistant-idle">
              <Feather size={28} />
              <p>
                先写下你的表达，
                <br />
                再一起检查它。
              </p>
              <small>系统会解释每项修改的原因，并保留修改前的版本。</small>
            </div>
          )}
          {continuation && (
            <div className="continuation-list">
              <h3>接下来可以这样写</h3>
              {continuation.candidates.map((candidate, index) => (
                <button
                  key={index}
                  disabled={
                    !!active ||
                    continuation.revisionId !== editor.doc.revisionId ||
                    editor.text !== editor.doc.text
                  }
                  onClick={() =>
                    action(async () => {
                      const current = await editor.flush()
                      const result = await api<{ draft: Draft }>(
                        '/continuations/' + continuation.id + '/apply',
                        'POST',
                        { index, expectedRevisionId: current.revisionId },
                      )
                      editor.replace(result.draft)
                      bump()
                    })
                  }
                >
                  <span className="english">{candidate}</span>
                  <span className="small">采用这句</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}

function Records() {
  const { data, error } = useRemote<{ records: LearningRecord[] }>('/records')
  const { action, bump, notify } = useServices()
  const [note, setNote] = useState(''),
    [target, setTarget] = useState<string>('relative')
  if (!data) return <Loading error={error} />
  return (
    <div className="page records-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">MAKE IT YOURS</span>
          <h1>留下学会的东西。</h1>
          <p>表达、易错点，以及下次想再练习的结构。</p>
        </div>
        <button
          className="secondary"
          onClick={() =>
            action(async () =>
              download(
                'english-learning-' + new Date().toISOString().slice(0, 10) + '.json',
                JSON.stringify(await api('/export'), null, 2),
              ),
            )
          }
        >
          <Download size={17} />
          导出学习数据
        </button>
      </div>
      <form
        className="record-form"
        onSubmit={(e) => {
          e.preventDefault()
          action(async () => {
            await api('/records', 'POST', { targetId: target, note })
            setNote('')
            bump()
            notify('学习笔记已保存。')
          })
        }}
      >
        <label className="field">
          记录一个值得再练习的表达
          <textarea
            aria-label="学习笔记"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="写下一个表达，或者自己的理解…"
            maxLength={1000}
            required
          />
        </label>
        <div className="row between">
          <div className="select-wrap">
            <select
              aria-label="笔记学习目标"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              {goals.map((goal) => (
                <option key={goal.id} value={goal.id}>
                  {goal.name}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </div>
          <button className="primary" disabled={!note.trim()}>
            <Plus size={16} />
            保存记录
          </button>
        </div>
      </form>
      {data.records.length ? (
        <div className="records-grid">
          {data.records.map((record) => (
            <article key={record.id} className="record-card">
              <div className="row between">
                <span className="pill">
                  {goals.find((goal) => goal.id === record.targetId)?.name ?? record.targetId}
                </span>
                <span className="small muted">{date(record.createdAt)}</span>
              </div>
              <p>{record.note}</p>
              <div className="record-meta">
                <span>
                  {record.independentSuccesses
                    ? record.independentSuccesses + ' 次独立合格'
                    : '待练习'}
                </span>
                <span>建议复习 · {date(record.dueAt)}</span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <Empty icon={<History size={28} />} title="每一点理解，都值得留下">
          可以在材料中收藏表达，也可以在这里写下自己的学习笔记。
        </Empty>
      )}
    </div>
  )
}
function SettingsModal({
  status,
  onClose,
  onSave,
}: {
  status: Status | null
  onClose(): void
  onSave(): void
}) {
  const [token, setToken] = useState(() => sessionStorage.getItem('english-access-token') ?? '')
  const { data: usage } = useRemote<{
    budget: number
    month: string
    breakdown: { cost: number; calls: number; status: string }[]
  }>('/usage')
  return (
    <Modal title="连接与设置" onClose={onClose}>
      <p className="muted modal-intro">
        学习应用通过后端服务访问千问，模型密钥始终保留在后端。
      </p>
      <div className="settings-summary">
        <div>
          <span>接口</span>
          <strong>/api/english/v1</strong>
        </div>
        <div>
          <span>当前模型</span>
          <strong>{status?.model ?? '尚未连接'}</strong>
        </div>
        <div>
          <span>模式</span>
          <strong>{status?.simulated ? '离线演示' : status ? '真实模型' : '待连接'}</strong>
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (token.trim()) sessionStorage.setItem('english-access-token', token.trim())
          else sessionStorage.removeItem('english-access-token')
          onSave()
        }}
      >
        <label className="field">
          应用访问令牌
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="对应服务端 ENGLISH_ACCESS_TOKEN"
          />
        </label>
        <p className="small muted">
          访问令牌只保存在当前浏览器会话。它与百炼模型 API Key 不同；本机开发且未配置令牌时可留空。
        </p>
        {usage && (
          <div className="usage-summary">
            <strong>本月模型费用估算</strong>
            <span>
              ¥{usage.breakdown.reduce((sum, row) => sum + row.cost, 0).toFixed(3)} / ¥
              {usage.budget}
            </span>
            <small>包含未知调用的预算预留，以供应商账单为准。</small>
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button className="primary">
            <Check size={16} />
            保存并连接
          </button>
        </div>
      </form>
    </Modal>
  )
}
