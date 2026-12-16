#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""G0生产桥黑盒检查。主输出严格为40项CompatibilityReport，详细cases另存。

python scripts/test-host-protocol.py --connection-file <private bridge.json> --output <report.json>
可选 --dotnet-test-project <Host.Tests.csproj> --dotnet-executable <fixed dotnet.exe>
会真实执行dotnet test --no-restore，保存TRX/退出码/源码摘要；不下载依赖。
未提供真实生产验证器测试或客户端/生命周期证据时保留NOT_TESTED，绝不测试Python镜像。
退出码：0桥检查完整通过，1存在失败，2未完成。其他39个Gate始终保留NOT_TESTED。
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import platform
import re
import subprocess
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPORT_DIRECTORY = ROOT
ORIGIN = "https://genome-wallpaper.invalid"
PROBE = b"ACGTRYSWKMBDHVNACGTACGT"
RENDER56 = b"ACGTTGCA" * 7
DATASET, REVISION = "compat-fixture", "probe-v1"
EXPOSED = {"x-dnawall-dataset-revision", "x-dnawall-record-id", "x-dnawall-start", "x-dnawall-end"}
MAX_BODY = 262144
PENDING_BEHAVIOR = {
    "protocol.clientNavigation": "真实客户端相同seq只应用一次、新命令生效、实例重启清旧序号、自动游览继续",
    "protocol.pairingLifecycle": "重启保持token、主动重配旧token失效、保存/显式端口冲突不漂移",
    "protocol.cancellationResources": "退出/取消后的资源清理与有界并发运行观察",
}
BEHAVIOR_ASSERTIONS = {
    "protocol.clientNavigation": {"sameSeqAppliedOnce", "newSeqAppliedOnce", "instanceReset", "travelContinues", "revisionSnapshotAtomic"},
    "protocol.pairingLifecycle": {"tokenPersistsOnRestart", "oldTokenRejectedAfterRepair", "firstPortSaved", "savedPortReused", "savedPortConflictFails", "explicitPortConflictFails"},
    "protocol.cancellationResources": {"cancelReleasesRequests", "exitReleasesListeners", "concurrencyBoundObserved"},
}


def utc_now():
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def redact(text, token):
    text = str(text)
    if isinstance(token, str) and token:
        text = text.replace(token, "<REDACTED>")
    return re.sub(r"http://127\.0\.0\.1:\d+/v1/[0-9a-f]{64}/?", "<REDACTED_BRIDGE_URL>", text)


def evidence_path(path):
    try:
        return Path(path).resolve().relative_to(ROOT).as_posix()
    except ValueError:
        try:
            return Path(os.path.relpath(Path(path).resolve(), REPORT_DIRECTORY)).as_posix()
        except ValueError:
            return str(Path(path).resolve())


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def template_checks():
    """从正式任务清单读取唯一40项ID/预期，不另维护一份清单。"""
    text = (ROOT / "docs/tasks/00-capability-probe.md").read_text(encoding="utf-8-sig")
    section = text.split("## 9. Gate", 1)[1].split("## 10.", 1)[0]
    items = re.findall(r"^\| `([^`]+)` \| true \| (.+?) \|$", section, re.M)
    items += re.findall(r"^- \[ \] `([^`]+)`（required:true）：(.+)$", section, re.M)
    if len(items) != 40 or len({key for key, _ in items}) != 40:
        raise ValueError("task-00 required checklist must contain 40 unique IDs")
    return [{"id": key, "required": True, "status": "NOT_TESTED", "expected": expected,
             "observed": "此桥协议运行未覆盖；需相应Gate的独立证据。", "evidenceFiles": [], "errorCode": None}
            for key, expected in items]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Client:
    def __init__(self, port, token):
        self.port = port
        self.base = f"http://127.0.0.1:{port}/v1/{token}/"
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def request(self, method, path, query=None, origin=None, host=None, extra=None):
        url = self.base + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        req = urllib.request.Request(url, method=method)
        req.add_header("Host", host or f"127.0.0.1:{self.port}")
        if origin is not None:
            req.add_header("Origin", origin)
        for key, value in (extra or {}).items():
            req.add_header(key, value)
        try:
            response = self.opener.open(req, timeout=3)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            headers = {}
            for key, value in response.headers.items():
                key = key.lower()
                headers[key] = headers[key] + ", " + value if key in headers else value
            body = response.read(MAX_BODY + 1)
            if len(body) > MAX_BODY:
                raise ValueError("response exceeded bounded probe body limit")
            return response.code, headers, body


def integer(value, minimum=0):
    return type(value) is int and minimum <= value <= 9007199254740991


def nonempty(value):
    return isinstance(value, str) and bool(value)


def public_payload(value, token):
    if isinstance(value, dict):
        return all(str(k).lower() not in {"token", "bridgeurl", "baseurl", "url", "href"}
                   and public_payload(v, token) for k, v in value.items())
    if isinstance(value, list):
        return all(public_payload(v, token) for v in value)
    return not isinstance(value, str) or ((not isinstance(token, str) or not token or token not in value) and "/v1/" not in value)


def manifest_valid(man, token):
    required = {"schemaVersion", "datasetId", "datasetRevision", "createdAtUtc", "title", "sourceFiles",
                "records", "importerVersion", "algorithmVersions", "diagnosticSummary", "capabilities"}
    if not isinstance(man, dict) or not required <= man.keys() or not public_payload(man, token):
        return False
    if type(man["schemaVersion"]) is not int or man["schemaVersion"] != 1 or man["datasetId"] != DATASET or man["datasetRevision"] != REVISION:
        return False
    try:
        timestamp = dt.datetime.fromisoformat(man["createdAtUtc"].replace("Z", "+00:00"))
        if timestamp.utcoffset() != dt.timedelta(0):
            return False
    except (ValueError, TypeError, AttributeError):
        return False
    if not nonempty(man["title"]) or "SYNTHETIC" not in man["title"] or not nonempty(man["importerVersion"]):
        return False
    algorithms, diagnostic, caps = man["algorithmVersions"], man["diagnosticSummary"], man["capabilities"]
    if not isinstance(algorithms, dict) or not all(isinstance(v, str) for v in algorithms.values()):
        return False
    if not isinstance(diagnostic, dict) or not all(integer(diagnostic.get(k)) for k in ("info", "warning", "error")):
        return False
    if not isinstance(caps, dict) or any(caps.get(k) is not v for k, v in
            {"sequence": True, "features": False, "statisticsTiles": False, "navigationState": True}.items()):
        return False
    sources = man["sourceFiles"]
    if not isinstance(sources, list):
        return False
    source_ids = set()
    for source in sources:
        if not isinstance(source, dict) or not {"id", "displayName", "format", "byteLength", "sha256"} <= source.keys():
            return False
        if not nonempty(source["id"]) or source["id"] in source_ids or not nonempty(source["displayName"]):
            return False
        if source["format"] not in ("fasta", "genbank", "gff3") or not integer(source["byteLength"]) or not re.fullmatch(r"[0-9a-fA-F]{64}", source["sha256"]):
            return False
        source_ids.add(source["id"])
    records = man["records"]
    if not isinstance(records, list) or len(records) != 2:
        return False
    seen = set()
    for record in records:
        if not isinstance(record, dict) or not {"id", "name", "accession", "lengthBp", "molecule", "topology", "topologySource", "strandedness", "annotationStatus", "sourceFileIds"} <= record.keys():
            return False
        rid = record["id"]
        if rid not in {"probe", "render56"} or rid in seen or not nonempty(record["name"]):
            return False
        seen.add(rid)
        if not integer(record["lengthBp"]) or record["lengthBp"] != {"probe": 23, "render56": 56}[rid]:
            return False
        if record["accession"] is not None and not nonempty(record["accession"]):
            return False
        if record["molecule"] != "DNA" or record["topology"] != "linear" or record["annotationStatus"] != "notProvided":
            return False
        if record["topologySource"] not in ("imported", "userOverride", "unknown") or record["strandedness"] not in ("single", "double", "unknown"):
            return False
        if not isinstance(record["sourceFileIds"], list) or any(s not in source_ids for s in record["sourceFileIds"]):
            return False
    return True


def state_valid(state, token):
    required = {"schemaVersion", "bridgeInstanceId", "stateRevision", "datasetId", "datasetRevision", "navigation", "status"}
    if not isinstance(state, dict) or not required <= state.keys() or not public_payload(state, token):
        return False
    if type(state["schemaVersion"]) is not int or state["schemaVersion"] != 1 or not integer(state["stateRevision"]):
        return False
    try:
        if str(uuid.UUID(state["bridgeInstanceId"])) != state["bridgeInstanceId"].lower():
            return False
    except (ValueError, TypeError, AttributeError):
        return False
    if state["status"] not in ("ready", "importing", "noDataset") or "navCommandSeq" in state:
        return False
    if state["status"] == "noDataset":
        return state["datasetId"] is None and state["datasetRevision"] is None and state["navigation"] is None
    if state["datasetId"] != DATASET or state["datasetRevision"] != REVISION:
        return False
    nav = state["navigation"]
    if nav is None:
        return True
    if not isinstance(nav, dict) or not {"navCommandSeq", "datasetRevision", "recordId", "focusBp", "selectedFeatureId", "selectedRestrictionId", "pauseTravel"} <= nav.keys():
        return False
    return (integer(nav["navCommandSeq"], 1) and nav["datasetRevision"] == REVISION
            and nav["recordId"] in {"probe", "render56"} and integer(nav["focusBp"])
            and nav["focusBp"] < {"probe": 23, "render56": 56}[nav["recordId"]]
            and nav["selectedFeatureId"] is None and nav["selectedRestrictionId"] is None
            and type(nav["pauseTravel"]) is bool)


def no_store(headers):
    return "no-store" in {x.strip().lower() for x in headers.get("cache-control", "").split(",")}


def cors_valid(headers, origin):
    exposed = {x.strip().lower() for x in headers.get("access-control-expose-headers", "").split(",")}
    vary = {x.strip().lower() for x in headers.get("vary", "").split(",")}
    return (headers.get("access-control-allow-origin") == origin and "origin" in vary
            and EXPOSED <= exposed and "access-control-allow-credentials" not in headers)


def native_validator_tests(args, output, add, token):
    if not args.dotnet_test_project:
        add("protocol.seq.windowBoundary", "实际生产验证器65536允许、65537抛WindowTooLarge",
            "NOT_TESTED", "未执行C#测试；可提供--dotnet-test-project，Python不维护镜像验证器。")
        return []
    project = Path(args.dotnet_test_project).resolve()
    results = output.parent / (output.stem + "-native-tests")
    results.mkdir(parents=True, exist_ok=True)
    trx = results / "production-validator.trx"
    # 不复用旧TRX；测试失败不得读取上次PASS。
    if trx.exists():
        trx.unlink()
    command = [args.dotnet_executable, "test", str(project), "--no-restore", "--configuration", "Release",
               "--filter", "FullyQualifiedName~SequenceWindowValidatorTests|FullyQualifiedName~BridgeModelTests|FullyQualifiedName~BridgeServerTests",
               "--logger", "trx;LogFileName=production-validator.trx", "--results-directory", str(results)]
    log = results / "dotnet-test.log"
    exit_code = None
    try:
        result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        exit_code = result.returncode
        log.write_text(redact(result.stdout + result.stderr, token), encoding="utf-8")
        status, observed = "FAIL", f"dotnet test exitCode={result.returncode}"
        if result.returncode == 0 and trx.is_file():
            tree = ET.parse(trx)
            outcomes = {node.get("testName", ""): node.get("outcome")
                        for node in tree.iter() if node.tag.rsplit("}", 1)[-1] == "UnitTestResult"}
            needed = ("SequenceWindowValidatorTests.Boundary65536IsAllowed", "SequenceWindowValidatorTests.OverMax65537IsRejected")
            if all(any(name.endswith(key) and outcome == "Passed" for name, outcome in outcomes.items()) for key in needed):
                status, observed = "PASS", "真实dotnet test成功；TRX包含生产验证器65536/65537两项通过。"
        if result.returncode != 0 and any(marker in result.stdout + result.stderr for marker in ("No .NET SDKs", "No SDKs", "SDK was not found")):
            status = "BLOCKED"
    except (OSError, subprocess.TimeoutExpired, ET.ParseError) as exc:
        log.write_text(type(exc).__name__ + " (no runtime test evidence accepted)", encoding="utf-8")
        status = "BLOCKED" if isinstance(exc, OSError) else "FAIL"
        observed = "真实测试未完成：" + type(exc).__name__
    sources = [ROOT / "apps/windows/GenomeWallpaper.Host/Bridge/SequenceWindowValidator.cs",
               ROOT / "apps/windows/GenomeWallpaper.Host.Tests/SequenceWindowValidatorTests.cs"]
    receipt = results / "execution.json"
    receipt.write_text(json.dumps({"schemaVersion": 1, "kind": "native-test-execution", "generatedAtUtc": utc_now(),
        "command": command, "status": status, "exitCode": exit_code, "sourceSha256": {evidence_path(p): sha256(p) for p in sources},
        "trxSha256": sha256(trx) if trx.is_file() else None, "logSha256": sha256(log)}, ensure_ascii=False, indent=2), encoding="utf-8")
    add("protocol.seq.windowBoundary", "实际生产验证器65536允许、65537抛WindowTooLarge", status, observed)
    return [evidence_path(p) for p in (receipt, log, trx) if p.is_file()]


def behavior_evidence(args, add, token):
    """接受明确的实际执行记录；文件存在本身不能让行为PASS。

    schemaVersion=1, kind='bridge-behavior-evidence', generatedAtUtc, environment,
    cases:[{id,status,observed,assertions:{各必需断言:bool},evidenceFiles:[相对本记录的文件]}]。
    assertion名见BEHAVIOR_ASSERTIONS。未交/未测保持NOT_TESTED；记录不完整判FAIL。
    """
    accepted = []
    records = {}
    record_path = None
    if args.behavior_evidence:
        try:
            record_path = Path(args.behavior_evidence).resolve()
            if record_path.stat().st_size > MAX_BODY:
                raise ValueError("behavior evidence too large")
            document = json.loads(record_path.read_text(encoding="utf-8-sig"))
            if (document.get("schemaVersion") != 1 or document.get("kind") != "bridge-behavior-evidence"
                    or not nonempty(document.get("generatedAtUtc")) or not isinstance(document.get("environment"), dict)
                    or not isinstance(document.get("cases"), list) or not public_payload(document, token)):
                raise ValueError("invalid behavior execution record")
            records = {r["id"]: r for r in document["cases"]}
            if len(records) != len(document["cases"]):
                raise ValueError("duplicate behavior records")
            accepted.append(evidence_path(record_path))
        except Exception as exc:
            add("protocol.behaviorEvidence", "有效、脱敏且含明确断言的实际执行记录", "FAIL", type(exc).__name__)
    for cid, expected in PENDING_BEHAVIOR.items():
        record = records.get(cid)
        if record is None:
            add(cid, expected, "NOT_TESTED", "需真实客户端/原生生命周期执行记录；HTTP静态值不充当行为证据。")
            continue
        status = record.get("status")
        observed = record.get("observed")
        assertions = record.get("assertions", {})
        files = record.get("evidenceFiles", [])
        valid = status in {"PASS", "FAIL", "NOT_TESTED", "BLOCKED"} and nonempty(observed)
        if status == "PASS":
            valid = valid and isinstance(assertions, dict) and all(assertions.get(k) is True for k in BEHAVIOR_ASSERTIONS[cid])
            valid = valid and isinstance(files, list) and bool(files)
            try:
                for filename in files:
                    artifact = (record_path.parent / filename).resolve()
                    if not artifact.is_file() or artifact.name.lower() == "bridge.json":
                        valid = False
                    else:
                        accepted.append(evidence_path(artifact))
            except (TypeError, ValueError):
                valid = False
        add(cid, expected, status if valid else "FAIL", observed if valid else "执行记录缺少必需断言/真实证据文件或状态非法。")
    return accepted


def run(args):
    global REPORT_DIRECTORY
    output = Path(args.output).resolve()
    REPORT_DIRECTORY = output.parent
    output.parent.mkdir(parents=True, exist_ok=True)
    case_file = output.with_name(output.stem + "-cases.json")
    checks = template_checks()
    cases, token, evidence = [], "", []

    def add(cid, expected, status, observed):
        cases.append({"id": cid, "status": status, "expected": expected,
                      "observed": redact(observed, token)[:1000]})

    def check(cid, expected, action):
        try:
            ok, observation = action()
            add(cid, expected, "PASS" if ok else "FAIL", observation)
        except Exception as exc:
            # 不记录响应原文/完整异常URL，防止序列和连接凭据进入分享日志。
            add(cid, expected, "FAIL", "request/validation exception=" + type(exc).__name__)

    try:
        connection = json.loads(Path(args.connection_file).read_text(encoding="utf-8-sig"))
        port, token = connection["port"], connection["token"]
        if type(connection.get("schemaVersion")) is not int or connection["schemaVersion"] != 1 or type(port) is not int or not 1024 <= port <= 65535 or not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("invalid private connection settings")
        client = Client(port, token)

        def manifest_case():
            st, hd, body = client.request("GET", "manifest", origin=ORIGIN)
            ok = st == 200 and manifest_valid(json.loads(body), token) and no_store(hd) and cors_valid(hd, ORIGIN) and hd.get("x-dnawall-dataset-revision") == REVISION and hd.get("content-type", "").split(";")[0].strip().lower() == "application/json"
            return ok, f"status={st}; completeManifest={ok}"
        check("protocol.manifest", "完整DatasetManifest/RecordSummary、两记录23/56、no-store、GET CORS", manifest_case)
        def cli_case():
            st, hd, body = client.request("GET", "manifest")
            ok = st == 200 and manifest_valid(json.loads(body), token) and no_store(hd) and "access-control-allow-origin" not in hd
            return ok, f"status={st}; nativeCliWithoutOrigin={ok}"
        check("protocol.origin.cli", "有效token的无Origin本机CLI可读取，不伪造ACAO", cli_case)

        def sequence_case(record, start, end, expected):
            st, hd, body = client.request("GET", "sequence", {"recordId": record, "datasetRevision": REVISION, "start": start, "end": end}, origin=ORIGIN)
            ok = (st == 200 and body == expected and len(body) == end - start and hd.get("content-length") == str(end - start)
                  and hd.get("content-type", "").split(";")[0].strip().lower() == "application/octet-stream"
                  and hd.get("x-dnawall-dataset-revision") == REVISION and hd.get("x-dnawall-record-id") == record
                  and hd.get("x-dnawall-start") == str(start) and hd.get("x-dnawall-end") == str(end) and no_store(hd) and cors_valid(hd, ORIGIN))
            return ok, f"status={st}; record={record}; bytes={len(body)}; expectedBytes={end-start}; bodyAndHeadersExact={ok}"
        for record, start, end, expected, cid in (
            ("probe", 0, 23, PROBE, "probeFull"), ("probe", 0, 22, PROBE[:22], "probe0_22"),
            ("probe", 22, 23, b"T", "probe22_23"), ("probe", 23, 23, b"", "probeEmpty"),
            ("render56", 0, 56, RENDER56, "render56Full"), ("probe", 0, 23, PROBE, "switchBackToProbe")):
            check("protocol.seq." + cid, "实际GET字节、ASCII长度、四个头、ACAO/Vary/Expose-Headers准确",
                  lambda r=record, s=start, e=end, b=expected: sequence_case(r, s, e, b))

        def error_case(method, path, query, status, code, origin=None, host=None, extra=None, bad_client=None):
            st, hd, body = (bad_client or client).request(method, path, query, origin, host, extra)
            payload = json.loads(body)
            ok = (st == status and no_store(hd) and type(payload.get("schemaVersion")) is int and payload["schemaVersion"] == 1
                  and isinstance(payload.get("error"), dict) and payload["error"].get("code") == code
                  and nonempty(payload["error"].get("message")) and public_payload(payload, token))
            if origin in ("null", "https://evil.example") and status == 403:
                ok = ok and "access-control-allow-origin" not in hd
            return ok, f"status={st}; expectedStatus={status}; publicErrorEnvelope={ok}"

        query = {"recordId": "probe", "datasetRevision": REVISION, "start": 0, "end": 5}
        invalid = [("missingParam", {k: v for k, v in query.items() if k != "recordId"}),
                   ("negative", dict(query, start=-1)), ("decimal", dict(query, start="1.5")),
                   ("exponent", dict(query, start="1e1")), ("huge", dict(query, end=2**63)),
                   ("startGtEnd", dict(query, start=6)), ("endGtLen", dict(query, end=24)),
                   ("unknownQuery", dict(query, extra=1))]
        for cid, q in invalid:
            check("protocol.bad." + cid, "非法参数400与公共错误外壳", lambda q=q: error_case("GET", "sequence", q, 400, "BAD_REQUEST"))
        check("protocol.bad.duplicate", "重复参数严格400", lambda: error_case("GET", "sequence?recordId=probe&recordId=x&datasetRevision=probe-v1&start=0&end=5", None, 400, "BAD_REQUEST"))
        for cid, path, q, status, code in (
            ("wrongRecord", "sequence", dict(query, recordId="nope"), 404, "RECORD_NOT_FOUND"),
            ("wrongRevision", "sequence", dict(query, datasetRevision="old"), 409, "REVISION_MISMATCH"),
            ("render56OverLen", "sequence", dict(query, recordId="render56", end=57), 400, "BAD_REQUEST"),
            ("unknownRoute", "does-not-exist", None, 404, "RESOURCE_NOT_FOUND"),
            ("manifestQuery", "manifest", {"extra": 1}, 400, "BAD_REQUEST"),
            ("stateQuery", "state", {"extra": 1}, 400, "BAD_REQUEST"),
            ("features501", "features", query, 501, "CAPABILITY_NOT_IMPLEMENTED"),
            ("tiles501", "tiles", {"recordId": "probe", "datasetRevision": REVISION, "level": 0, "tileIndex": 0}, 501, "CAPABILITY_NOT_IMPLEMENTED")):
            check("protocol.bad." + cid, f"{status} {code}", lambda p=path, q=q, st=status, code=code: error_case("GET", p, q, st, code))
        wrong = ("a" if token[0] != "a" else "b") + token[1:]
        check("protocol.bad.wrongToken", "完整错token路径401", lambda: error_case("GET", "manifest", None, 401, "UNAUTHORIZED", bad_client=Client(port, wrong)))
        check("protocol.bad.wrongTokenOptions", "OPTIONS也必须验证token", lambda: error_case("OPTIONS", "sequence", None, 401, "UNAUTHORIZED", origin=ORIGIN, extra={"Access-Control-Request-Method": "GET"}, bad_client=Client(port, wrong)))
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            check("protocol.method." + method, "写方法405不改变状态", lambda m=method: error_case(m, "manifest", None, 405, "METHOD_NOT_ALLOWED"))
        check("protocol.origin.publicDeny", "公网Origin403且不反射", lambda: error_case("GET", "manifest", None, 403, "FORBIDDEN", origin="https://evil.example"))
        check("protocol.host.invalid", "非法Host403", lambda: error_case("GET", "manifest", None, 403, "FORBIDDEN", host="malicious.local:" + str(port)))
        if not args.allow_null_origin:
            check("protocol.origin.null", "默认null Origin403", lambda: error_case("GET", "manifest", None, 403, "FORBIDDEN", origin="null"))
        else:
            def null_case():
                st, hd, body = client.request("GET", "manifest", origin="null")
                return st == 200 and cors_valid(hd, "null") and no_store(hd) and manifest_valid(json.loads(body), token), f"status={st}; explicitAllowNullOrigin=true"
            check("protocol.origin.null", "已确证WE null Origin后的显式兼容模式", null_case)

        def preflight():
            st, hd, body = client.request("OPTIONS", "sequence", origin=ORIGIN,
                extra={"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "accept"})
            methods = {x.strip() for x in hd.get("access-control-allow-methods", "").split(",")}
            headers = {x.strip().lower() for x in hd.get("access-control-allow-headers", "").split(",")}
            ok = st == 204 and body == b"" and methods == {"GET", "OPTIONS"} and headers == {"accept"} and cors_valid(hd, ORIGIN) and no_store(hd) and "x-dnawall-dataset-revision" not in hd
            return ok, f"status={st}; realPreflightHeaders={ok}"
        check("protocol.cors.preflight", "真实preflight204、精确ACAO、限定请求头、无伪revision", preflight)
        check("protocol.cors.rejectUnknownHeader", "不反射任意请求头", lambda: error_case("OPTIONS", "sequence", None, 403, "FORBIDDEN", origin=ORIGIN, extra={"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "X-Arbitrary-Header"}))
        check("protocol.cors.rejectWriteMethod", "拒绝写方法preflight", lambda: error_case("OPTIONS", "sequence", None, 403, "FORBIDDEN", origin=ORIGIN, extra={"Access-Control-Request-Method": "POST"}))

        def state_case():
            st, hd, body = client.request("GET", "state", origin=ORIGIN)
            state = json.loads(body)
            ok = st == 200 and state_valid(state, token) and state["status"] == "ready" and no_store(hd) and cors_valid(hd, ORIGIN) and hd.get("x-dnawall-dataset-revision") == REVISION
            return ok, f"status={st}; completeState={ok}; clientDedupNotInferred=true"
        check("protocol.state", "完整BridgeState/Nav结构/UUID/安全整数/revision/GET头", state_case)
    except Exception as exc:
        add("protocol.connection", "有效私有连接配置和本机桥", "FAIL", "connection/setup exception=" + type(exc).__name__)

    evidence += native_validator_tests(args, output, add, token)
    evidence += behavior_evidence(args, add, token)
    case_file.write_text(json.dumps({"schemaVersion": 1, "kind": "bridge-protocol-cases", "generatedAtUtc": utc_now(),
        "cases": cases}, ensure_ascii=False, indent=2), encoding="utf-8")
    evidence.insert(0, evidence_path(case_file))
    failed = sum(c["status"] == "FAIL" for c in cases)
    incomplete = sum(c["status"] in ("NOT_TESTED", "BLOCKED") for c in cases)
    gate_status = "FAIL" if failed else "NOT_TESTED" if incomplete else "PASS"
    for check_row in checks:
        if check_row["id"] == "bridge.protocol":
            check_row.update(status=gate_status, observed=f"实际用例={len(cases)}；FAIL={failed}；未测/受阻={incomplete}。详情见cases附件。",
                             evidenceFiles=evidence, errorCode="PROTOCOL_CHECK_FAIL" if failed else None)
    report = {"schemaVersion": 1, "task": "00", "generatedAtUtc": utc_now(),
              "environment": {"os": platform.platform(), "python": platform.python_version(), "runMode": "bridge-protocol",
                              "allowNullOrigin": args.allow_null_origin, "runtimeMode": None},
              "overall": "FAIL" if failed else "INCOMPLETE", "checks": checks}
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"bridge.protocol={gate_status}; cases={len(cases)}; failed={failed}; incomplete={incomplete}")
    return 1 if failed else 2 if incomplete else 0


def main():
    parser = argparse.ArgumentParser(description="Token-safe production G0 bridge checks; no Python validator mirror.")
    parser.add_argument("--connection-file", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--allow-null-origin", action="store_true", help="仅在WE实际Origin已确证且桥显式启用同模式时使用")
    parser.add_argument("--dotnet-test-project", help="真实生产测试csproj；使用--no-restore，不下载/安装")
    parser.add_argument("--dotnet-executable", default="dotnet", help="已安装/已引导的固定dotnet可执行文件")
    parser.add_argument("--behavior-evidence", help="客户端/配对/取消的实际执行记录；格式见behavior_evidence函数")
    return run(parser.parse_args())


if __name__ == "__main__":
    raise SystemExit(main())
