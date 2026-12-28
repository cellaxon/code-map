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

it('finds jobs of XXL-JOB and listeners of RocketMQ', async () => {
  const jobs = `package a;
@Component class Jobs {
  static final String NAME = "tidyJob";
  @XxlJob("closeOrders") void close() {}
  @XxlJob(value = NAME, init = "x") ReturnT<String> tidy(String s) { return null; }
}`
  const listeners = `package a;
@Component @RocketMQMessageListener(topic = "paid", consumerGroup = "g") class OnPaid implements RocketMQListener<String> { public void onMessage(String s) {} void help(String s) {} }
abstract class Base<T> implements RocketMQListener<T> { public void onMessage(T t) { handle(t); } abstract void handle(T t); }
@RocketMQMessageListener(consumerGroup = "g", topic = Topics.SENT) class OnSent extends Base<String> { void handle(String s) {} }
@RocketMQMessageListener(topic = "nothing", consumerGroup = "g") class Empty {}`
  expect(await listed({ 'src/a/Jobs.java': jobs, 'src/a/On.java': listeners })).toEqual([
    'LISTENER paid -> OnPaid.onMessage',
    'LISTENER Topics.SENT -> Base.onMessage',
    'SCHEDULER Jobs.close (XXL-JOB closeOrders) -> Jobs.close',
    'SCHEDULER Jobs.tidy (XXL-JOB tidyJob) -> Jobs.tidy',
  ])
})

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

it('finds jobs of Quartz, each class with the steps it fills in', async () => {
  const java = `package a;
class Direct implements Job { M m; public void execute(JobExecutionContext c) { m.write(); } void execute(String s) {} }
@Component class Bean extends QuartzJobBean { protected void executeInternal(JobExecutionContext c) {} }
abstract class Base implements Job {
  public void execute(JobExecutionContext c) { executeInternal(c); }
  protected abstract void executeInternal(JobExecutionContext c);
}
class One extends Base { M m; protected void executeInternal(JobExecutionContext c) { m.write(); } }
class Two extends Base { M m; protected void executeInternal(JobExecutionContext c) { m.read(); } }
class Batch implements Job { M m; public void execute(JobExecution e) { m.read(); } }
class Helper { M m; void execute(JobExecutionContext c) { m.read(); } }`
  const a = await analyzeAt(tempProject({ 'src/a/M.java': mapper, 'src/a/Direct.java': java }).root)
  expect(a.summary.endpoints.map((e) => `${e.http} ${e.path} ${e.data ? (e.writes ? 'writes' : 'reads') : '-'}`)).toEqual([
    'SCHEDULER Bean.executeInternal (Quartz) -',
    'SCHEDULER Direct.execute (Quartz) writes',
    'SCHEDULER One.execute (Quartz) writes',
    'SCHEDULER Two.execute (Quartz) reads',
  ])
  expect(a.flow('ep:scheduler:a.Two>a.Base#execute(JobExecutionContext)').nodes.map((n) => n.label)).toEqual(['SCHEDULER Two.execute (Quartz)', 'Base.execute', 'Two.executeInternal', 'M.read', '@Select'])
  expect(a.summary.gaps.entryCandidates.map((c) => c.class)).toEqual(['a.Batch', 'a.Helper'])
})

it('tells when a job of Quartz runs, where the code ties the two together', async () => {
  const job = (name: string): string => `class ${name} implements Job { M m; public void execute(JobExecutionContext c) { m.write(); } }`
  const java = `package a;
${['Beans', 'Called', 'Named', 'Direct', 'First', 'Second', 'Factory', 'Lost', 'Unclear'].map((n) => job(`${n}Job`)).join('\n')}
@Configuration class One {
  @Value("\${jobs.cron:0 0 * * * ?}") String cron;
  @Bean JobDetail beans() { return JobBuilder.newJob(BeansJob.class).storeDurably().build(); }
  @Bean Trigger trigger(JobDetail detail) { return TriggerBuilder.newTrigger().forJob(detail).withSchedule(CronScheduleBuilder.cronSchedule(cron)).build(); }
}
@Configuration class Two {
  static final String NIGHT = "0 0 3 * * ?";
  @Bean JobDetail called() { return JobBuilder.newJob().ofType(CalledJob.class).build(); }
  @Bean JobDetail named() { return JobBuilder.newJob(NamedJob.class).build(); }
  @Bean Trigger calledTrigger() { return newTrigger().forJob(called()).withSchedule(cronSchedule(NIGHT)).build(); }
  @Bean Trigger namedTrigger(@Qualifier("named") JobDetail job) { return newTrigger().forJob(job).withSchedule(simpleSchedule().withIntervalInMinutes(5).repeatForever()).build(); }
  @Bean Trigger other(JobDetail nobody) { return newTrigger().forJob(nobody).withSchedule(cronSchedule("1 1 1 * * ?")).build(); }
}
class Three {
  void direct(Scheduler s) { JobDetail d = newJob(DirectJob.class).build(); s.scheduleJob(d, newTrigger().withSchedule(cronSchedule("0 1 * * * ?")).build()); }
  void both(Scheduler s) {
    s.scheduleJob(newJob(FirstJob.class).build(), newTrigger().withSchedule(cronSchedule("0 2 * * * ?")).build());
    s.scheduleJob(newJob(SecondJob.class).build(), newTrigger().withSchedule(cronSchedule("0 3 * * * ?")).build());
  }
  void unclear(Scheduler s) { JobDetail a = newJob(LostJob.class).build(); JobDetail b = newJob(UnclearJob.class).build(); s.scheduleJob(b, newTrigger().withSchedule(cronSchedule("0 4 * * * ?")).build()); }
}
@Configuration class Four {
  @Bean JobDetailFactoryBean factoryDetail() { JobDetailFactoryBean f = new JobDetailFactoryBean(); f.setJobClass(FactoryJob.class); return f; }
  @Bean CronTriggerFactoryBean factoryTrigger(JobDetail factoryDetail) { CronTriggerFactoryBean f = new CronTriggerFactoryBean(); f.setJobDetail(factoryDetail); f.setCronExpression("0 5 * * * ?"); return f; }
}`
  expect(await listed({ 'src/a/Jobs.java': java })).toEqual(
    [
      'BeansJob.execute (Quartz; cron ${jobs.cron})', 'CalledJob.execute (Quartz; cron 0 0 3 * * ?)', 'DirectJob.execute (Quartz; cron 0 1 * * * ?)', 'FactoryJob.execute (Quartz; cron 0 5 * * * ?)',
      'FirstJob.execute (Quartz; cron 0 2 * * * ?)', 'LostJob.execute (Quartz)', 'NamedJob.execute (Quartz; every 5 min)', 'SecondJob.execute (Quartz; cron 0 3 * * * ?)', 'UnclearJob.execute (Quartz)',
    ].map((x) => `SCHEDULER ${x} -> ${x.split(' ')[0]}`),
  )
})

it('finds interceptors that lead to data', async () => {
  const java = `package a;
@Component class Auth implements HandlerInterceptor {
  M m;
  public boolean preHandle(HttpServletRequest q, HttpServletResponse s, Object handler) { return m.read() > 0; }
  public void afterCompletion(HttpServletRequest q, HttpServletResponse s, Object handler, Exception e) { m.write(); }
  public void postHandle(HttpServletRequest q, HttpServletResponse s, Object handler, ModelAndView v) { }
}
class Old extends HandlerInterceptorAdapter { M m; public boolean preHandle(HttpServletRequest q, HttpServletResponse s, Object handler) { return m.read() > 0; } }
class Web implements WebRequestInterceptor { M m; public void preHandle(WebRequest q) { m.read(); } }
class Other implements HandlerInterceptor { M m; public void preHandle(String name) { m.read(); } }`
  const a = await analyzeAt(tempProject({ 'src/a/M.java': mapper, 'src/a/Auth.java': java }).root)
  expect(a.summary.endpoints.map((e) => `${e.http} ${e.path}${e.writes ? ' writes' : ''}`)).toEqual(['INTERCEPTOR Auth.afterCompletion writes', 'INTERCEPTOR Auth.preHandle', 'INTERCEPTOR Old.preHandle', 'INTERCEPTOR Web.preHandle'])
  expect(a.summary.gaps.entryCandidates.map((c) => c.class)).toEqual(['a.Other'])
})

it('finds filters that lead to data, apart from the requests they run on', async () => {
  const java = `package a;
@Component class Once extends OncePerRequestFilter { M m; protected void doFilterInternal(HttpServletRequest q, HttpServletResponse s, FilterChain c) { m.read(); c.doFilter(q, s); } }
class Plain implements Filter {
  M m;
  private void doFilter(HttpServletRequest q, HttpServletResponse s, FilterChain c) { m.write(); }
  public void doFilter(ServletRequest q, ServletResponse s, FilterChain c) { doFilter((HttpServletRequest) q, (HttpServletResponse) s, c); }
}
class Cors implements Filter { public void doFilter(ServletRequest q, ServletResponse s, FilterChain c) { c.doFilter(q, s); } }
class Reactive implements WebFilter { M m; public Mono<Void> filter(ServerWebExchange x, WebFilterChain c) { m.read(); return c.filter(x); } }
class Login extends UsernamePasswordAuthenticationFilter {
  M m;
  public Authentication attemptAuthentication(HttpServletRequest q, HttpServletResponse s) { return null; }
  protected void successfulAuthentication(HttpServletRequest q, HttpServletResponse s, FilterChain c, Authentication a) { m.write(); }
}
class Words implements TokenFilter { M m; public boolean filter(String s) { return m.read() > 0; } }`
  const a = await analyzeAt(tempProject({ 'src/a/M.java': mapper, 'src/a/C.java': project['src/a/C.java'], 'src/a/Once.java': java }).root)
  expect(a.summary.endpoints.map((e) => `${e.id} ${e.http} ${e.path}`)).toEqual([
    'ep:a.C#x() GET /x',
    'ep:filter:a.Login#successfulAuthentication(HttpServletRequest,HttpServletResponse,FilterChain,Authentication) FILTER Login.successfulAuthentication',
    'ep:filter:a.Once#doFilterInternal(HttpServletRequest,HttpServletResponse,FilterChain) FILTER Once.doFilterInternal',
    'ep:filter:a.Plain#doFilter(ServletRequest,ServletResponse,FilterChain) FILTER Plain.doFilter',
    'ep:filter:a.Reactive#filter(ServerWebExchange,WebFilterChain) FILTER Reactive.filter',
  ])
  expect(a.flow('ep:a.C#x()').nodes.map((n) => n.label)).not.toContain('Once.doFilterInternal')
  expect(a.summary.gaps.entryCandidates.map((c) => c.class)).toEqual(['a.Words'])
})

it('shows a filter that was recorded once, on the requests it was recorded for', async () => {
  const filter = 'package a; @Component class Auth extends OncePerRequestFilter { M m; protected void doFilterInternal(HttpServletRequest q, HttpServletResponse s, FilterChain c) { m.read(); } }'
  const { root } = tempProject({ 'src/a/M.java': mapper, 'src/a/C.java': project['src/a/C.java'], 'src/a/Auth.java': filter })
  const record = addEntryPoint(await analyzeAt(root), { type: 'filter', name: 'auth', class: 'Auth', method: 'doFilterInternal', appliesTo: ['*'] })
  const a = await analyzeAt(root)
  expect(a.summary.endpoints.map((e) => `${e.id} ${e.http} ${e.path}`)).toEqual(['ep:a.C#x() GET /x', `ep:${record.id} FILTER auth`])
  expect(a.flow('ep:a.C#x()').nodes.map((n) => n.label)).toContain('Auth.doFilterInternal')
})

it('does not offer a default method that every implementation replaces', async () => {
  const port = 'package a; interface Port { M m = null; default int one() { return m.read(); } default int two() { return m.read(); } }'
  const { summary } = await analyzeAt(tempProject({ 'src/a/M.java': mapper, 'src/a/Port.java': port, 'src/a/P.java': 'package a; class P implements Port { public int one() { return 1; } }' }).root)
  expect(summary.gaps.entryCandidates.map((c) => c.method)).toEqual(['two'])
})

const jobs = async (config: string, ...names: string[]) => (await analyzeAt(tempProject({ 'src/a/M.java': mapper, 'src/a/C.java': ['package a;', ...names.map((n) => `class ${n} implements Job { M m; public void execute(JobExecutionContext c) { m.read(); } }`), config].join('\n') }).root)).summary.endpoints.map((e) => e.path)
it('tells the time of a job from the parameter of a bean', async () => {
  expect(await jobs('@Configuration class Q { @Bean JobDetail job() { return JobBuilder.newJob(A.class).build(); } @Bean Trigger t(JobDetail job, @Value("${jobs.cron}") String cron) { return TriggerBuilder.newTrigger().forJob(job).withSchedule(CronScheduleBuilder.cronSchedule(cron)).build(); } }', 'A')).toEqual(['A.execute (Quartz; cron ${jobs.cron})'])
})

it('gives no time to a job that has none', async () => {
  expect(await jobs('class Q { void s(Scheduler s) { s.scheduleJob(newJob(A.class).build(), newTrigger().withSchedule(cronSchedule("0 2 * * * ?")).build()); s.addJob(newJob(B.class).storeDurably().build(), true); } }', 'A', 'B')).toEqual(['A.execute (Quartz; cron 0 2 * * * ?)', 'B.execute (Quartz)'])
})

it('says nothing about a time that the code does not tell', async () => {
  expect(await jobs('class Q { void s(Scheduler s, Props p) { s.scheduleJob(newJob(A.class).build(), newTrigger().withSchedule(cronSchedule(p.getCron())).build()); } }', 'A')).toEqual(['A.execute (Quartz)'])
  expect(await jobs('class Q { void s(Scheduler s, String expr) { s.scheduleJob(newJob(A.class).build(), newTrigger().withSchedule(cronSchedule(expr)).build()); } }', 'A')).toEqual(['A.execute (Quartz)'])
})

it('finds a job by the name of its bean', async () => {
  const t = (q: string) => `@Bean Trigger t(@Qualifier("${q}") JobDetail job) { return newTrigger().forJob(job).withSchedule(cronSchedule("0 0 1 * * ?")).build(); }`
  expect(await jobs(`@Configuration class Q { @Bean("cleanup") JobDetail make() { return newJob(A.class).build(); } ${t('other')} }`, 'A')).toEqual(['A.execute (Quartz)'])
  expect(await jobs(`@Configuration class Q { @Bean("cleanup") JobDetail make() { return newJob(A.class).build(); } @Bean JobDetail b() { return newJob(B.class).build(); } ${t('cleanup')} }`, 'A', 'B')).toEqual(['A.execute (Quartz; cron 0 0 1 * * ?)', 'B.execute (Quartz)'])
  expect(await jobs('@Configuration class Q { @Bean JobDetail a() { return newJob(A.class).build(); } @Bean Trigger t() { return newTrigger().forJob(this.a()).withSchedule(cronSchedule("0 0 1 * * ?")).build(); } }', 'A')).toEqual(['A.execute (Quartz; cron 0 0 1 * * ?)'])
})

it('reads an interval that is a long', async () => {
  expect(await jobs('class Q { void s(Scheduler s) { s.scheduleJob(newJob(A.class).build(), newTrigger().withSchedule(simpleSchedule().withIntervalInMilliseconds(5_000L)).build()); } }', 'A')).toEqual(['A.execute (Quartz; every 5000 ms)'])
})
