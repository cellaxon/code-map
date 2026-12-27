// When the jobs of Quartz run: a job and its trigger are put together in code, often in two bean methods.
import type { MethodData } from './model'
import type { ClassInfo, MethodInfo, Program } from './program'

/** Calls that are given the class of a job. */
const JOB_CALLS = new Set(['newJob', 'ofType', 'setJobClass'])
const DETAIL = /^JobDetail(?:FactoryBean)?$/
const UNITS: Record<string, string> = { withIntervalInMilliseconds: 'ms', withIntervalInSeconds: 's', withIntervalInMinutes: 'min', withIntervalInHours: 'h' }

type Found = { job: ClassInfo } | { time: string }

/** Jobs and times in the order in which a method names them. */
function found(program: Program, m: MethodInfo): Found[] {
  return m.calls.flatMap((call): Found[] => {
    if (JOB_CALLS.has(call.name)) {
      const [arg] = call.args
      const type = arg?.k === 'type' ? /^Class<([\w$.]+)>$/.exec(arg.type)?.[1] : undefined
      const { cls } = type ? program.resolveType(type, m.owner, m) : {}
      return cls ? [{ job: cls }] : []
    }
    if (call.text === undefined) return []
    const unit = UNITS[call.name]
    if (unit) return /^\d[\d_]*L?$/i.test(call.text) ? [{ time: `every ${call.text.replace(/[_L]/gi, '')} ${unit}` }] : []
    if (!/cron/i.test(call.name)) return []
    const text = program.configuredText(call.text, m.owner)
    return text ? [{ time: `cron ${text}` }] : []
  })
}

const isDetail = (p: MethodData['params'][number]): boolean => DETAIL.test(p.type.split('.').pop() ?? '')

/** The times of each job, as far as the code ties them together. */
export function quartzTimes(program: Program): Map<ClassInfo, string[]> {
  const out = new Map<ClassInfo, string[]>()
  const add = (job: ClassInfo, time: string): void => {
    const known = out.get(job) ?? []
    if (!known.includes(time)) out.set(job, [...known, time])
  }
  /** Methods that make one job, which a trigger may name. */
  const makers: { method: MethodInfo; beans: string[]; job: ClassInfo }[] = []
  const triggers: { method: MethodInfo; times: string[] }[] = []
  for (const cls of program.classes) {
    for (const method of cls.methods) {
      const parts = found(program, method)
      if (!parts.length) continue
      const jobs = parts.flatMap((p) => ('job' in p ? [p.job] : []))
      const times = parts.flatMap((p) => ('time' in p ? [p.time] : []))
      const [job] = jobs
      if (!job) triggers.push({ method, times })
      else if (!times.length) {
        if (jobs.length === 1) makers.push({ method, beans: program.beanNames(method), job })
      } else if (jobs.length === 1) for (const t of times) add(job, t)
      // One after the other: job, time, job, time. The last one may have none.
      else if (parts.every((p, i) => 'job' in p === (i % 2 === 0))) times.forEach((t, i) => add(jobs[i] as ClassInfo, t))
    }
  }
  for (const { method, times } of triggers) {
    const own = makers.filter((x) => x.method.owner === method.owner)
    const jobOf = (is: (x: (typeof makers)[number]) => boolean): ClassInfo[] => (own.some(is) ? own : makers).filter(is).map((x) => x.job)
    const details = method.params.filter(isDetail)
    const jobs = [
      ...method.calls.filter((c) => !c.obj || c.obj.k === 'this').flatMap((c) => jobOf((x) => x.method.name === c.name)),
      ...details.flatMap((p) => jobOf((x) => x.beans.includes(program.askedBean(p, method.owner) ?? p.name))),
    ]
    // The parameter may have another name than the only bean there is, unless it asks for one by name.
    if (!jobs.length && details.length === 1 && details[0]?.bean === undefined) jobs.push(...own.map((x) => x.job))
    if (new Set(jobs).size === 1) for (const t of times) add(jobs[0] as ClassInfo, t)
  }
  return out
}
