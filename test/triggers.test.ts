import { expect, it } from 'vitest'
import { addEntryPoint } from '../src/core/record-edits'
import { analyzeAt, tempProject } from './helpers/project'

const mapper = 'package a; @Mapper public interface M { @Update("x") void write(); @Select("x") int read(); }'
const listed = async (files: Record<string, string>): Promise<string[]> => {
  const { summary } = await analyzeAt(tempProject({ 'src/a/M.java': mapper, ...files }).root)
  return summary.endpoints.map((e) => `${e.http} ${e.path} -> ${e.handler}`)
}

it('finds scheduled methods and shows when they run', async () => {
  const java = `package a;
@Component class Jobs {
  static final String NIGHT = "0 0 1 * * *";
  @Scheduled(cron = "0 0 3 * * *", zone = "UTC") void cron() {}
  @Scheduled(cron = NIGHT) void constant() {}
  @Scheduled(fixedRate = 5000) void rate() {}
  @Scheduled(fixedDelay = 5, timeUnit = TimeUnit.MINUTES, initialDelay = 1) void delay() {}
  @Scheduled(fixedDelayString = "\${jobs.delay}") void property() {}
  @Scheduled(cron = "0 0 1 * * *") @Scheduled(cron = "0 0 2 * * *") void twice() {}
  @Schedules({@Scheduled(cron = "0 0 4 * * *"), @Scheduled(fixedRate = 10)}) void container() {}
  @Nightly void composed() {}
  void notScheduled() {}
}`
  const nightly = 'package a; @Scheduled(cron = "@daily") public @interface Nightly {}'
  expect(await listed({ 'src/a/Jobs.java': java, 'src/a/Nightly.java': nightly })).toEqual([
    'SCHEDULER Jobs.composed (cron @daily) -> Jobs.composed',
    'SCHEDULER Jobs.constant (cron 0 0 1 * * *) -> Jobs.constant',
    'SCHEDULER Jobs.container (cron 0 0 4 * * *; fixedRate 10 ms) -> Jobs.container',
    'SCHEDULER Jobs.cron (cron 0 0 3 * * *) -> Jobs.cron',
    'SCHEDULER Jobs.delay (fixedDelay 5 MINUTES) -> Jobs.delay',
    'SCHEDULER Jobs.property (fixedDelay ${jobs.delay}) -> Jobs.property',
    'SCHEDULER Jobs.rate (fixedRate 5000 ms) -> Jobs.rate',
    'SCHEDULER Jobs.twice (cron 0 0 1 * * *; cron 0 0 2 * * *) -> Jobs.twice',
  ])
})

it('finds message listeners and shows what they listen to', async () => {
  const java = `package a;
@Component class On {
  @KafkaListener(id = "x", topics = {"a.one", "a.two"}, groupId = "g") void topics(String s) {}
  @KafkaListener(topics = Topics.PAID) void constant(String s) {}
  @KafkaListener(topicPartitions = @TopicPartition(topic = "b", partitions = {"0", "1"})) void partition(String s) {}
  @KafkaListeners({@KafkaListener(id = "y", topics = "c"), @KafkaListener(topics = "d")}) void container(String s) {}
  @RabbitListener(queues = "e") void queue(String s) {}
  @RabbitListener(bindings = @QueueBinding(exchange = @Exchange(value = "ex"), value = @Queue(value = "f", durable = "true"))) void binding(String s) {}
  @RabbitListener(bindings = @QueueBinding(value = @Queue, exchange = @Exchange("ex"))) void anonymous(String s) {}
  @JmsListener(destination = "g") void jms(String s) {}
  @SqsListener("h") void sqs(String s) {}
  @EventListener void inProcess(Object e) {}
}`
  const classLevel = `package a;
@Component @KafkaListener(topics = "i") class Many {
  @KafkaHandler void one(String s) {}
  @KafkaHandler(isDefault = true) void other(Object o) {}
  @RabbitHandler void wrongKind(Object o) {}
  void helper() {}
}`
  expect(await listed({ 'src/a/On.java': java, 'src/a/Many.java': classLevel })).toEqual([
    'LISTENER a.one, a.two -> On.topics',
    'LISTENER b -> On.partition',
    'LISTENER c, d -> On.container',
    'LISTENER e -> On.queue',
    'LISTENER f -> On.binding',
    'LISTENER g -> On.jms',
    'LISTENER h -> On.sqs',
    'LISTENER i -> Many.one',
    'LISTENER i -> Many.other',
    'LISTENER On.anonymous -> On.anonymous',
    'LISTENER Topics.PAID -> On.constant',
  ])
})

const project = {
  'src/a/M.java': mapper,
  'src/a/C.java': 'package a; @RestController class C { M m; @GetMapping("/x") int x() { return m.read(); } }',
  'src/a/Job.java': 'package a; @Component class Job { M m; @Scheduled(cron = "0 0 3 * * *") void run() { m.write(); } }',
  'src/a/F.java': 'package a; @Component class F { M m; void doFilter() { m.read(); } @EventListener void on(Object e) { m.read(); } }',
}

it('traces them to their data, and no longer lists them as gaps', async () => {
  const a = await analyzeAt(tempProject(project).root)
  expect(a.summary.endpoints.map((e) => [e.id, e.writes, e.data, e.source])).toEqual([
    ['ep:a.C#x()', false, true, undefined],
    ['ep:scheduler:a.Job#run()', true, true, undefined],
  ])
  expect(a.flow('ep:scheduler:a.Job#run()').nodes.map((n) => n.label)).toEqual(['SCHEDULER Job.run (cron 0 0 3 * * *)', 'Job.run', 'M.write', '@Update'])
  expect(a.reach('m:a.M#write()').map((e) => e.http)).toEqual(['SCHEDULER'])
  // Who publishes the event is worth asking an agent, so event listeners inside the application stay in the list.
  expect(a.summary.gaps.entryCandidates.map((c) => c.method)).toEqual(['doFilter', 'on'])
})

it('shows a job that was recorded before once, with the name it was given', async () => {
  const { root } = tempProject(project)
  const record = addEntryPoint(await analyzeAt(root), { type: 'scheduler', name: 'nightly', class: 'Job', method: 'run' })
  const { summary } = await analyzeAt(root)
  expect(summary.endpoints.map((e) => [e.id, `${e.http} ${e.path}`])).toEqual([['ep:a.C#x()', 'GET /x'], [`ep:${record.id}`, 'SCHEDULER nightly']])
  expect(summary.annotations.map((r) => r.status)).toEqual(['ok'])
})

it('adds a filter on every request to requests only', async () => {
  const { root } = tempProject(project)
  addEntryPoint(await analyzeAt(root), { type: 'filter', name: 'auth', class: 'F', method: 'doFilter', appliesTo: ['*'] })
  const a = await analyzeAt(root)
  const labels = (id: string): string[] => a.flow(id).nodes.map((n) => n.label)
  expect(labels('ep:a.C#x()')).toContain('F.doFilter')
  expect(labels('ep:scheduler:a.Job#run()')).not.toContain('F.doFilter')
})

it('finds what runs at the start, if it leads to data', async () => {
  const java = `package a;
@Component class Start {
  M m;
  @EventListener(ApplicationReadyEvent.class) void ready() { m.write(); }
  @EventListener void refreshed(ContextRefreshedEvent e) { m.read(); }
  @EventListener void own(Object e) { m.read(); }
  @EventListener(ContextClosedEvent.class) void closed() { m.read(); }
  @PostConstruct void fill() { m.read(); }
  @PostConstruct void prepare() { }
}
@Component class Runner implements ApplicationRunner { M m; public void run(ApplicationArguments args) { m.write(); } }
@Component class Old implements ApplicationListener<ApplicationStartedEvent> { M m; public void onApplicationEvent(ApplicationStartedEvent e) { m.read(); } }
@Configuration class Beans { @Bean CommandLineRunner sample(M m) { return args -> m.write(); } @Bean CommandLineRunner other() { return Runners.none(); } }`
  const root = tempProject({ 'src/a/M.java': mapper, 'src/a/Start.java': java }).root
  const { summary } = await analyzeAt(root)
  expect(summary.endpoints.map((e) => `${e.http} ${e.path}`)).toEqual([
    'STARTUP Beans.sample (CommandLineRunner)',
    'STARTUP Old.onApplicationEvent (ApplicationStartedEvent)',
    'STARTUP Runner.run (ApplicationRunner)',
    'STARTUP Start.fill (@PostConstruct)',
    'STARTUP Start.ready (ApplicationReadyEvent)',
    'STARTUP Start.refreshed (ContextRefreshedEvent)',
  ])
  expect(summary.gaps.entryCandidates.map((c) => c.method).sort()).toEqual(['closed', 'own'])
})

it('does not offer a default method that every implementation replaces', async () => {
  const port = 'package a; interface Port { M m = null; default int one() { return m.read(); } default int two() { return m.read(); } }'
  const { summary } = await analyzeAt(tempProject({ 'src/a/M.java': mapper, 'src/a/Port.java': port, 'src/a/P.java': 'package a; class P implements Port { public int one() { return 1; } }' }).root)
  expect(summary.gaps.entryCandidates.map((c) => c.method)).toEqual(['two'])
})
