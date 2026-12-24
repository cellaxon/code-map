// Tool descriptions and answers. Agents read these, so they are kept apart from the texts of the UI.
import type { Locale } from '../shared/messages'

const en = {
  instructions:
    'Code Map traces the HTTP endpoints, scheduled methods and message listeners of a Java Spring backend down to their SQL statements and entities. Start with list_endpoints or find_usages, then trace_endpoint. Every line carries file:line, so go straight to the code.',
  listEndpoints: 'HTTP endpoints of the Spring project, then its scheduled methods (SCHEDULER) and message listeners (LISTENER). filter is a part of the path or handler name. Each line says whether the path writes data and whether a connection is uncertain.',
  traceEndpoint:
    'The call path of one endpoint: controller → service → mapper or repository → where it is specified (mapper XML statement, entity, request and response DTO). Every line has file:line. endpoint looks like "GET /articles/{slug}", or is a part of a line of list_endpoints.',
  findUsages: 'Finds the endpoints that pass through a class, method, mapper statement id, entity, DTO or file (the impact of a change). name is a part of the name.',
  listGaps:
    'What the map does not know: methods that lead to data access but that no known entry point reaches (possibly filters, validators, GraphQL, event listeners), uncertain connections, and records that are broken or need another look. Read the code first, then fill the gaps with add_entry_point or add_link.',
  addEntryPoint:
    'Records an entry point the static analysis missed. The path below the method is then traced automatically. The class and method must exist, or the record is refused. For something that runs as part of other endpoints (a filter on every request, a validator of one request) list them in applies_to as "METHOD /path", or "*" for all. Record only what you confirmed by reading the code.',
  addLink:
    'Records a call the static analysis missed (published event to listener, AOP, reflection). line is the line inside the calling method that shows the connection; a line outside the method is refused.',
  removeAnnotation: 'Deletes a record. The id is given when it is recorded and by list_gaps.',
  argType: 'Kind of entry point',
  argName: 'Text to display, for example "mutation updateArticle" or "JWT check on every request"',
  argMethod: 'Method name; with parameter types when it is overloaded, for example "handle(String)"',
  argEntryNote: 'One line on why this is an entry point',
  argLimit: 'Most lines to list of each kind of gap; 40 when absent',
  argLine: 'Line number of the evidence in the calling method',
  writes: 'writes',
  addedEntry: 'added entry point',
  added: 'added by agent',
  addedConfirmed: 'added, confirmed by a person',
  sameAsAbove: '(same as above)',
  noEndpoint: 'No matching endpoint.',
  noEndpointHint: 'No matching endpoint. Check with list_endpoints.',
  several: 'Several endpoints match:',
  noItem: 'Nothing matches.',
  more: '... and {count} more. Use a more specific name.',
  moreGaps: '... and {count} more; pass a larger limit to see them',
  coverageNone: 'State of the map: no known gaps (static analysis plus recorded additions).',
  coverage: 'State of the map: {count} gaps (entry point candidates {candidates}, uncertain {uncertain}, broken records {broken}, records to check again {stale}, files not read in full {files}). See list_gaps.',
  hCandidates: '## Entry point candidates: {count} (methods that lead to data but whose caller was not found)',
  clues: 'clues',
  none: 'none',
  extends: 'extends ',
  leadsTo: 'leads to',
  hUncertain: '## Uncertain connections: {count}',
  hBroken: '## Broken records: {count} (the code they point at is gone; remove or record again)',
  hStale: '## Records to check again: {count} (the evidence changed after they were recorded)',
  hFiles: '## Files not read in full: {count}',
  hUnused: '## SQL statements that nothing calls: {count}',
  noGaps: 'No known gaps.',
  recorded: 'Recorded',
  evidence: 'evidence',
  removed: 'Removed',
}
export type McpText = typeof en

const ko: McpText = {
  instructions:
    'Code Map은 Java Spring 백엔드의 HTTP 엔드포인트, 스케줄러, 메시지 리스너가 어떤 SQL 구문과 엔티티까지 닿는지 잇는다. list_endpoints나 find_usages로 시작해 trace_endpoint로 경로를 본다. 줄마다 file:line이 있으니 바로 코드로 가면 된다.',
  listEndpoints: 'Spring 프로젝트의 HTTP 엔드포인트와 스케줄러(SCHEDULER), 메시지 리스너(LISTENER) 목록. filter는 경로·핸들러 이름의 부분 문자열. 각 줄에 쓰기 여부와 불확실한 연결 여부를 표시한다.',
  traceEndpoint:
    '엔드포인트 하나의 호출 경로: 컨트롤러 → 서비스 → Mapper/Repository → 명세 파일(Mapper XML 구문, 엔티티, 요청·응답 DTO). 줄마다 file:line. endpoint는 "GET /articles/{slug}" 형식 또는 list_endpoints 줄의 일부.',
  findUsages: '클래스·메서드·Mapper 구문 id·엔티티·DTO·파일 이름으로, 그것을 거치는 엔드포인트를 찾는다(변경 영향 범위). name은 부분 문자열.',
  listGaps:
    '지도의 빈 곳 목록. 정적 분석이 스스로 찾은 것: 데이터 접근 코드에 닿지만 알려진 진입점에서 닿지 않는 메서드(필터·검증기·GraphQL·이벤트 리스너일 가능성), 불확실한 연결, 깨지거나 재확인이 필요한 기록. 코드를 읽어 확인한 뒤 add_entry_point나 add_link로 채운다.',
  addEntryPoint:
    '정적 분석이 못 잡은 진입점을 기록한다. 그 메서드 아래의 경로는 도구가 정적 분석으로 이어 준다. class와 method는 프로젝트에 실제로 있어야 하며 없으면 거절된다. 다른 엔드포인트의 일부로 실행되는 것(모든 요청에 도는 필터, 특정 요청의 검증기)은 applies_to에 "METHOD /path" 또는 "*"를 적어 그 엔드포인트의 경로에 합친다. 코드를 읽어 확인한 것만 기록할 것.',
  addLink: '정적 분석이 못 잡은 호출 연결을 기록한다(이벤트 발행→리스너, AOP, 리플렉션 등). line은 from 메서드 안에서 그 연결의 근거가 되는 줄이며, 메서드 범위 밖이면 거절된다.',
  removeAnnotation: '기록 하나를 지운다. id는 기록할 때와 list_gaps에서 알려 준다.',
  argType: '진입점의 종류',
  argName: '표시 이름. 예: "mutation updateArticle", "모든 요청의 JWT 인증"',
  argMethod: '메서드 이름. 오버로드가 있으면 매개변수 타입까지. 예: "handle(String)"',
  argEntryNote: '왜 진입점인지 한 줄 근거',
  argLimit: '빈 곳의 종류마다 보여 줄 최대 줄 수. 없으면 40',
  argLine: '호출하는 메서드 안에서 근거가 되는 줄 번호',
  writes: '쓰기',
  addedEntry: '추가된 진입점',
  added: '에이전트추가',
  addedConfirmed: '추가·사람확인',
  sameAsAbove: '(위와 같음)',
  noEndpoint: '일치하는 엔드포인트 없음',
  noEndpointHint: '일치하는 엔드포인트 없음. list_endpoints로 확인하세요.',
  several: '여러 개가 일치합니다:',
  noItem: '일치하는 항목 없음',
  more: '... 외 {count}개. 이름을 더 좁혀 주세요.',
  moreGaps: '... 외 {count}개. limit을 늘리면 보입니다.',
  coverageNone: '지도 상태: 알려진 빈 곳 없음 (정적 분석 + 기록된 추가분).',
  coverage: '지도 상태: 빈 곳 {count}개 (진입점 후보 {candidates}, 불확실 {uncertain}, 깨진 기록 {broken}, 재확인 필요 {stale}, 다 읽지 못한 파일 {files}). list_gaps로 확인하세요.',
  hCandidates: '## 진입점 후보 {count}개 (호출하는 곳을 찾지 못했지만 데이터에 닿는 메서드)',
  clues: '단서',
  none: '없음',
  extends: '상위: ',
  leadsTo: '닿는 곳',
  hUncertain: '## 불확실한 연결 {count}개',
  hBroken: '## 깨진 기록 {count}개 (대상 코드가 없어짐, remove_annotation으로 지우거나 다시 기록)',
  hStale: '## 재확인 필요 {count}개 (기록한 뒤 근거가 바뀜)',
  hFiles: '## 다 읽지 못한 파일 {count}개',
  hUnused: '## 호출하는 곳이 없는 SQL 구문 {count}개',
  noGaps: '알려진 빈 곳이 없습니다.',
  recorded: '기록함',
  evidence: '근거',
  removed: '지움',
}

export const mcpText = (locale: Locale): McpText => (locale === 'ko' ? ko : en)
export const fill = (text: string, params: Record<string, string | number>): string => text.replace(/\{(\w+)\}/g, (all, name: string) => (name in params ? String(params[name]) : all))
