import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { analyzeAt, tempProject } from './helpers/project'

const IMPORTS = `import com.baomidou.mybatisplus.annotation.*;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.baomidou.mybatisplus.extension.activerecord.Model;
import com.baomidou.mybatisplus.extension.service.IService;
import com.baomidou.mybatisplus.extension.service.impl.ServiceImpl;
import com.baomidou.mybatisplus.extension.toolkit.Db;
import org.springframework.stereotype.*;
import org.springframework.web.bind.annotation.*;
`
const java = (files: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(files).map(([name, body]) => [`src/a/${name}.java`, `package a;\n${IMPORTS}${body}`]))
const analyzeJava = (files: Record<string, string>, more: Record<string, string> = {}): Promise<Analysis> => analyzeAt(tempProject({ ...java(files), ...more }).root)

const tables = (a: Analysis): string[] =>
  a.graph
    .items()
    .filter((i) => i.kind === 'table')
    .map((i) => `${i.label}: ${a.table(i.id)?.reach.map((e) => `${e.path} ${e.op}`).sort().join(', ')}`)
    .sort()
const labels = (a: Analysis, path: string): string[] =>
  a
    .flow(a.summary.endpoints.find((e) => e.path === path)?.id ?? '')
    .nodes.filter((n) => n.depth > 1)
    .map((n) => `${n.kind} ${n.label}${n.op ? ` ${n.op}` : ''}${n.uncertain ? '?' : ''}`)

const USER = '@TableName("sys_user") public class User { Long id; Long getId() { return id; } }'

it('finds the table behind the built-in methods of a mapper', async () => {
  const a = await analyzeJava(
    {
      User: USER,
      // Without an annotation the name comes from the class, with an underscore before every capital.
      APIKey: 'public class APIKey { Long id; }',
      Log: '@TableName(schema = "audit", autoResultMap = true) public class Log { }',
      UserMapper: 'public interface UserMapper extends BaseMapper<User> { User byName(String name); }',
      KeyMapper: 'public interface KeyMapper extends BaseMapper<APIKey> { }',
      LogMapper: 'public interface LogMapper extends BaseMapper<Log> { }',
      C: `@RestController class C { UserMapper users; KeyMapper keys; LogMapper logs;
  @GetMapping("/one") Object one() { return users.selectById(1L); }
  @PostMapping("/add") void add(User u) { users.insert(u); }
  @PostMapping("/key") void key() { keys.updateById(new APIKey()); }
  @GetMapping("/logs") Object logs() { return logs.selectCount(null); }
  @GetMapping("/own") Object own() { return users.byName("x"); }
}`,
    },
    { 'src/UserMapper.xml': '<mapper namespace="a.UserMapper"><select id="byName">select * from sys_user join dept on 1 = 1</select></mapper>' },
  )
  expect(tables(a)).toEqual(['a_p_i_key: /key write', 'audit.log: /logs read', 'dept: /own read', 'sys_user: /add write, /one read, /own read'])
  expect(labels(a, '/one')).toEqual(['mapper UserMapper.selectById read', 'entity User'])
  expect(a.summary.gaps.uncertain).toEqual([])
})

it('follows the methods a service inherits, and those it has its own version of', async () => {
  const a = await analyzeJava({
    User: USER,
    Audit: 'public class Audit { }',
    UserMapper: 'public interface UserMapper extends BaseMapper<User> { }',
    AuditMapper: 'public interface AuditMapper extends BaseMapper<Audit> { }',
    UserService: 'public interface UserService extends IService<User> { void rename(); Object active(); Object first(); }',
    UserServiceImpl: `@Service public class UserServiceImpl extends ServiceImpl<UserMapper, User> implements UserService {
  AuditMapper audits;
  @Override public boolean save(User u) { audits.insert(new Audit()); return super.save(u); }
  public void rename() { lambdaUpdate().eq(User::getId, 1L).set(User::getId, 2L).update(); }
  public Object active() { return this.list(); }
  public Object first() { return baseMapper.selectList(null).stream().map(u -> u.getId()).toList(); }
}`,
    C: `@RestController class C { UserService users;
  @PostMapping("/save") void save(User u) { users.save(u); }
  @PostMapping("/rename") void rename() { users.rename(); }
  @GetMapping("/active") Object active() { return users.active(); }
  @GetMapping("/first") Object first() { return users.first(); }
  @GetMapping("/get") Object get() { return users.getById(1L); }
  @GetMapping("/chain") Object chain() { return users.lambdaQuery().eq(User::getId, 1L).orderByAsc(User::getId).list(); }
  @GetMapping("/mapper") Object mapper() { return users.getBaseMapper().selectById(1L); }
  @DeleteMapping("/remove") void remove() { users.removeById(1L); }
  @GetMapping("/build") Object build() { return users.lambdaQuery().eq(User::getId, 1L); }
}`,
  })
  expect(tables(a)).toEqual([
    'audit: /save write',
    'sys_user: /active read, /chain read, /first read, /get read, /mapper read, /remove write, /rename write, /save write',
  ])
  expect(labels(a, '/save')).toEqual(['service UserServiceImpl.save', 'mapper AuditMapper.insert write', 'service UserServiceImpl.save write', 'entity Audit', 'entity User'])
  expect(labels(a, '/build')).toEqual([])
})

it('takes the table for a default method of a shared mapper from the mapper that is called', async () => {
  const a = await analyzeJava({
    User: USER,
    Dept: 'public class Dept { }',
    BaseMapperX: `public interface BaseMapperX<T, V> extends BaseMapper<T> {
  default V view(Long id) { return view(id, true); }
  default V view(Long id, boolean x) { T t = this.selectById(id); return null; }
  default boolean addAll(java.util.List<T> list) { return Db.saveBatch(list); }
  default Class<V> viewClass() { return null; }
}`,
    UserMapper: 'public interface UserMapper extends BaseMapperX<User, String> { default Object mine() { return selectList(null); } }',
    DeptMapper: 'public interface DeptMapper extends BaseMapperX<Dept, String> { }',
    C: `@RestController class C { UserMapper users; DeptMapper depts;
  @GetMapping("/view") Object view() { return users.view(1L); }
  @PostMapping("/all") void all() { depts.addAll(null); }
  @GetMapping("/mine") Object mine() { return users.mine(); }
  @GetMapping("/class") Object type() { return users.viewClass(); }
}`,
  })
  expect(tables(a)).toEqual(['dept: /all write', 'sys_user: /mine read, /view read'])
  expect(labels(a, '/mine')).toEqual(['mapper UserMapper.mine', 'mapper UserMapper.selectList read', 'entity User'])
  expect(a.summary.gaps.uncertain).toEqual([])
  expect(a.summary.gaps.entryCandidates).toEqual([])
})

it('follows a chain of the project and methods that are declared again', async () => {
  const a = await analyzeJava({
    User: USER,
    Chain: `import com.baomidou.mybatisplus.core.conditions.AbstractLambdaWrapper;
public class Chain<T> extends AbstractLambdaWrapper<T, Chain<T>> { private final BaseMapperX<T> mapper;
  public Chain(BaseMapperX<T> mapper) { this.mapper = mapper; }
  public T one() { return mapper.selectOne(this); }
  public int drop() { return mapper.delete(this); }
}`,
    BaseMapperX: 'public interface BaseMapperX<T> extends BaseMapper<T> { default Chain<T> lambda() { return new Chain<>(this); } }',
    UserMapper: 'public interface UserMapper extends BaseMapperX<User> { @Guarded int updateById(User u); User selectByName(String name); }',
    C: `@RestController class C { UserMapper users;
  @GetMapping("/one") Object one() { return users.lambda().eq(User::getId, 1L).one(); }
  @DeleteMapping("/drop") void drop() { users.lambda().eq(User::getId, 1L).drop(); }
  @PostMapping("/update") void update(User u) { users.updateById(u); }
  @GetMapping("/name") Object name() { return users.selectByName("x"); }
}`,
  })
  expect(tables(a)).toEqual(['sys_user: /drop write, /one read, /update write'])
  // Declared by the project, and nothing says what it does.
  expect(a.summary.gaps.uncertain.map((u) => `${u.note} ${u.label}`)).toEqual(['sqlNotFound UserMapper.selectByName'])
})

it('reads the static methods and entities that save themselves', async () => {
  const a = await analyzeJava({
    User: USER,
    Note: 'public class Note extends Model<Note> { }',
    C: `@RestController class C {
  @PostMapping("/db") void db(User u) { Db.save(u); }
  @GetMapping("/by") Object by() { return Db.getById(1L, User.class); }
  @GetMapping("/query") Object query() { return Db.lambdaQuery(User.class).eq(User::getId, 1L).one(); }
  @PostMapping("/note") void note() { new Note().insert(); }
}`,
    UserMapper: 'public interface UserMapper extends BaseMapper<User> { }',
  })
  expect(tables(a)).toEqual(['note: /note write', 'sys_user: /by read, /db write, /query read'])
})

it('leaves other types of the same name alone', async () => {
  const a = await analyzeAt(
    tempProject({
      'src/a/C.java': `package a; import org.springframework.web.bind.annotation.*; import org.other.BaseMapper; import cn.hutool.db.Db;
@RestController class C { M m; @GetMapping("/x") Object x() { Db.save(1); return m.selectById(1L); } }`,
      'src/a/M.java': 'package a; import org.other.BaseMapper; public interface M extends BaseMapper<User> { }',
      'src/a/User.java': 'package a; public class User { }',
    }).root,
  )
  expect(tables(a)).toEqual([])
})

it('tells an own method from the one of the library with the same name', async () => {
  const a = await analyzeJava({
    User: USER,
    Filter: '@Data public class Filter { String name; }',
    UserMapper: `import com.baomidou.mybatisplus.core.conditions.query.*;
public interface UserMapper extends BaseMapper<User> {
  default java.util.List<User> selectList(Filter f) { return selectList(new LambdaQueryWrapper<User>().eq(User::getId, 1)); }
  default java.util.List<User> selectList(String name, Object value) { return this.selectList(new QueryWrapper<User>().eq(name, value)); }
}`,
    C: `@RestController class C { UserMapper users;
  @GetMapping("/filter") Object a() { return users.selectList(new Filter().setName("x")); }
  @GetMapping("/value") Object b() { return users.selectList("name", 1); }
}`,
  })
  expect(tables(a)).toEqual(['sys_user: /filter read, /value read'])
  expect(a.graph.gaps.uncertain).toEqual([])
})
