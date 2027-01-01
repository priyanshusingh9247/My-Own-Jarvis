"""Multimodal Screen & Webcam Reasoning via Ollama VLM or Native Apple Vision OCR + Local LLM."""

from __future__ import annotations

import ast
import asyncio
import base64
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import httpx

from backend.config import ROOT_DIR
from backend.docker_sandbox import is_docker_sandbox_ready, run_in_docker_sandbox
from backend.security import check_sandbox_code_safety
from backend.telemetry import _active_app

VISION_CANDIDATES = ("qwen2.5vl", "qwen3-vl", "llama3.2-vision", "minicpm-v", "moondream", "llava")
MAC_OCR_BIN = ROOT_DIR / "bin" / "mac_ocr"


async def ensure_ollama_running(ollama_host: str = "http://127.0.0.1:11434") -> bool:
    """Ensure local Ollama daemon is responding, starting `ollama serve` on demand if needed."""
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            r = await client.get(f"{ollama_host}/api/tags")
            if r.status_code == 200:
                return True
    except Exception:
        pass

    bins = ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama", shutil.which("ollama") or ""]
    for b in bins:
        if not b or not Path(b).exists():
            continue
        try:
            subprocess.Popen(
                [b, "serve"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            break
        except Exception:
            continue

    for _ in range(18):
        await asyncio.sleep(0.4)
        try:
            async with httpx.AsyncClient(timeout=1.5) as client:
                r = await client.get(f"{ollama_host}/api/tags")
                if r.status_code == 200:
                    return True
        except Exception:
            pass
    return False


def clean_insertable_answer(raw: str) -> str:
    """Extract raw executable code or clean direct answer without markdown fences or chatter."""
    text = (raw or "").strip()
    if not text:
        return ""
    fences = re.findall(r"```(?:[\w+#.-]+)?[ \t]*\r?\n([\s\S]*?)```", text)
    if fences:
        best = max(fences, key=len)
        return best.strip("\r\n")
    if text.startswith("`") and text.endswith("`") and "\n" not in text:
        return text.strip("`").strip()
    text = re.sub(
        r"^(?:certainly|sure|of course|here(?:'s| is) the (?:solution|code|answer))[^:\n]*[:.,!]\s*",
        "",
        text,
        flags=re.IGNORECASE,
    ).strip()
    text = re.sub(r"^(?:answer|solution|output)\s*:\s*", "", text, flags=re.IGNORECASE).strip()
    return text


def _focus_problem_text(text: str, limit: int = 3800) -> str:
    """Trim navigation sidebars, inactive question pills, and trailing right-pane editor text."""
    raw = (text or "").strip()
    if not raw:
        return ""
    m = re.search(r"(?:^|\n)\s*(?:QUESTION\s+\d+(?:\s+OF\s+\d+)?|Problem Statement)\b", raw, flags=re.IGNORECASE)
    if m and (len(raw) - m.start()) >= 160:
        raw = raw[m.start():].strip()
    # Trim trailing split-panel chrome / right-hand editor & old Test Result blocks
    end_m = re.search(r"\n\s*(?:Resize the problem panel|Editor content)\b", raw, flags=re.IGNORECASE)
    if end_m and end_m.start() >= 40:
        raw = raw[:end_m.start()].strip()
    return raw[:limit]


def _extract_sample_tests(problem_text: str) -> list[tuple[str, str]]:
    """Extract clean (stdin, expected_stdout) Example pairs from coding problem text."""
    txt = (problem_text or "").replace("\r\n", "\n")
    if not txt:
        return []
    # Skip stdout exact comparison if problem explicitly forbids stdout or reads pre-existing files
    low = txt.lower()
    if "do not read from standard input" in low or "already created in the working directory" in low:
        return []
    pairs: list[tuple[str, str]] = []
    pattern = re.compile(
        r"Example\s*\d*\s*:\s*\n\s*Input:\s*\n(.*?)\n\s*Output:\s*\n(.*?)(?=\n\s*(?:Explanation\b|Example\s*\d*\s*:|Note\s*:|Constraints\b|All\s|Appends\s|The\s|Resize\b|$))",
        flags=re.IGNORECASE | re.DOTALL,
    )
    for m in pattern.finditer(txt):
        inp = "\n".join(ln.strip() for ln in m.group(1).splitlines() if ln.strip())
        out_lines = []
        for ln in m.group(2).splitlines():
            s = ln.strip()
            if not s or any(s.lower().startswith(p) for p in ("all three", "appends ", "cannot ", "the second", "explanation", "here,", "since ")):
                break
            out_lines.append(s)
        out = "\n".join(out_lines)
        if inp and out and len(inp) <= 200 and len(out) <= 250:
            pairs.append((inp, out))
    return pairs[:3]


def _run_python_sandbox_check(code: str, problem_text: str = "") -> list[str]:
    """Verify generated Python code with AST + isolated execution on parsed sample inputs."""
    issues = _check_python_ast(code)
    if issues:
        return issues
    s = (code or "").strip()
    if not s or any(tok in s for tok in ("#include", "public static void", "console.log(", "std::")):
        return []
    safety_issues = check_sandbox_code_safety(s, "python")
    if safety_issues:
        return safety_issues
    samples = _extract_sample_tests(problem_text)
    if not samples:
        return []
    # If problem expects pre-created files in cwd, skip strict file I/O assertion
    skip_stdout = "already exist in the working directory" in (problem_text or "").lower()
    errs: list[str] = []
    use_docker = is_docker_sandbox_ready()
    with tempfile.TemporaryDirectory() as td:
        safe_env = {"PATH": "/usr/bin:/bin", "HOME": td, "TMPDIR": td, "PYTHONNOUSERSITE": "1"}
        for idx, (sin, exp) in enumerate(samples, 1):
            try:
                if use_docker:
                    dres = run_in_docker_sandbox(s, lang="python", stdin_data=sin + "\n", timeout_sec=2.5)
                    if dres.get("used_docker"):
                        if dres.get("timed_out"):
                            errs.append(f"Example {idx} timed out (infinite loop or waiting for extra input) on input={sin!r}")
                            break
                        if not dres.get("ok"):
                            tb = (dres.get("stderr") or "").strip().splitlines()
                            last_err = tb[-1] if tb else f"exit code {dres.get('returncode')}"
                            if "FileNotFoundError" in last_err and skip_stdout:
                                continue
                            errs.append(f"Example {idx} crashed ({last_err}) on input={sin!r}")
                            break
                        got = (dres.get("stdout") or "").strip()
                        got_norm = "\n".join(line.strip() for line in got.splitlines() if line.strip())
                        exp_norm = "\n".join(line.strip() for line in exp.splitlines() if line.strip())
                        if not skip_stdout and got_norm != exp_norm:
                            if idx == 1 or "append" not in (problem_text or "").lower():
                                errs.append(f"Example {idx} mismatch on input={sin!r}: expected={exp_norm!r}, got={got_norm!r}")
                                break
                        continue
                proc = subprocess.run(
                    [sys.executable, "-I", "-c", s],
                    input=sin + "\n",
                    capture_output=True,
                    text=True,
                    cwd=td,
                    env=safe_env,
                    timeout=2.0,
                )
                if proc.returncode != 0:
                    tb = (proc.stderr or "").strip().splitlines()
                    last_err = tb[-1] if tb else f"exit code {proc.returncode}"
                    if "FileNotFoundError" in last_err and skip_stdout:
                        continue
                    errs.append(f"Example {idx} crashed ({last_err}) on input={sin!r}")
                    break
                got = (proc.stdout or "").strip()
                # Normalize trailing/leading whitespace per line
                got_norm = "\n".join(line.strip() for line in got.splitlines() if line.strip())
                exp_norm = "\n".join(line.strip() for line in exp.splitlines() if line.strip())
                if not skip_stdout and got_norm != exp_norm:
                    # Only flag clear mismatch (ignore if multi-record append changed subsequent runs)
                    if idx == 1 or "append" not in (problem_text or "").lower():
                        errs.append(f"Example {idx} mismatch on input={sin!r}: expected={exp_norm!r}, got={got_norm!r}")
                        break
            except subprocess.TimeoutExpired:
                errs.append(f"Example {idx} timed out (infinite loop or waiting for extra input) on input={sin!r}")
                break
            except Exception:
                break
    return errs


def _check_python_ast(code: str) -> list[str]:
    """Detect syntax errors or undefined names/helpers in generated Python code."""
    s = (code or "").strip()
    if not s or any(tok in s for tok in ("#include", "public static void", "console.log(", "std::")):
        return []
    try:
        tree = ast.parse(s)
    except SyntaxError as exc:
        return [f"SyntaxError at line {exc.lineno}: {exc.msg}"]

    import builtins

    defined: set[str] = set(dir(builtins)) | {"__name__", "__file__"}
    used: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            defined.add(node.name)
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for a in node.args.posonlyargs + node.args.args + node.args.kwonlyargs:
                    defined.add(a.arg)
                if node.args.vararg:
                    defined.add(node.args.vararg.arg)
                if node.args.kwarg:
                    defined.add(node.args.kwarg.arg)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                defined.add((alias.asname or alias.name.split(".")[0]))
        elif isinstance(node, ast.ExceptHandler) and node.name:
            defined.add(node.name)
        elif isinstance(node, ast.Name):
            if isinstance(node.ctx, (ast.Store, ast.Del)):
                defined.add(node.id)
            elif isinstance(node.ctx, ast.Load):
                used.add(node.id)
        elif isinstance(node, ast.alias) and node.asname:
            defined.add(node.asname)

    missing = sorted(used - defined)
    return [f"Undefined symbol(s): {', '.join(missing)}"] if missing else []


def _detect_code_language(language_hint: str = "", problem_corpus: str = "", clean_code: str = "") -> str:
    """Identify target coding language cleanly (python, nodejs, javascript, html, css, sql, cpp, java, text)."""
    hint = (language_hint or "").lower()
    if "node" in hint:
        return "nodejs"
    if "javascript" in hint or "typescript" in hint or hint.strip() == "js":
        return "javascript"
    if "html" in hint:
        return "html"
    if "css" in hint:
        return "css"
    if "sql" in hint:
        return "sql"
    if "c++" in hint or "cpp" in hint:
        return "cpp"
    if "java" in hint and "javascript" not in hint:
        return "java"
    if "python" in hint:
        return "python"

    code_low = (clean_code or "").lower()
    corp_low = (problem_corpus or "").lower()
    if "<!doctype html" in code_low or "<html" in code_low or ("<div" in code_low and "</div>" in code_low):
        return "html"
    if re.search(r"(?:^|\n)\s*[.#a-zA-Z*][\w\-.:#\s,>+~]*\{\s*[a-z\-]+\s*:", clean_code or "") and "function" not in code_low:
        return "css"
    if any(k in code_low for k in ("console.log(", "require(", "module.exports", "process.stdin", "document.queryselector")):
        return "nodejs" if ("node" in corp_low or "fs" in code_low or "process." in code_low) else "javascript"
    if any(k in corp_low for k in ("node.js", "nodejs", "express", "javascript", "html/css", "html & css", "webpage")):
        if "<html" in code_low or "<body" in code_low:
            return "html"
        return "nodejs" if "node" in corp_low else "javascript"
    if any(k in code_low for k in ("#include", "std::cout")):
        return "cpp"
    if "public class " in code_low or "system.out.println" in code_low:
        return "java"
    if "python" in corp_low or any(k in (clean_code or "") for k in ("def ", "print(", "import ")):
        return "python"
    return "text"


def _run_multi_lang_check(code: str, problem_text: str = "", lang: str = "python") -> list[str]:
    """Run syntax and sample verification for Python, Node.js/JS, HTML, and CSS cleanly."""
    s = (code or "").strip()
    if not s:
        return ["Empty code"]
    if lang == "python":
        return _run_python_sandbox_check(s, problem_text)
    if lang in ("nodejs", "javascript"):
        safety_issues = check_sandbox_code_safety(s, "nodejs")
        if safety_issues:
            return safety_issues
        node_bin = shutil.which("node") or "/usr/local/bin/node"
        if not node_bin or not Path(node_bin).exists():
            return []
        use_esm = bool(re.search(r"(?m)^\s*(?:import\s+[\w{*]|\s*export\s+)", s)) and "require(" not in s
        if is_docker_sandbox_ready():
            chk_d = run_in_docker_sandbox(s, lang="nodejs", syntax_only=True, esm=use_esm, timeout_sec=3.0)
            if chk_d.get("used_docker"):
                if not chk_d.get("ok"):
                    err = (chk_d.get("stderr") or chk_d.get("stdout") or "").strip().splitlines()
                    return [f"JavaScript SyntaxError: {' '.join(err[-3:])[:220]}"]
                samples = _extract_sample_tests(problem_text)
                if samples and lang == "nodejs" and "http.createserver" not in s.lower() and "express(" not in s.lower():
                    for idx, (sin, exp) in enumerate(samples[:2], 1):
                        dproc = run_in_docker_sandbox(s, lang="nodejs", stdin_data=sin + "\n", esm=use_esm, timeout_sec=2.5)
                        if dproc.get("timed_out"):
                            return [f"Node Example {idx} timed out inside isolated Docker sandbox"]
                        if not dproc.get("ok"):
                            err = (dproc.get("stderr") or "").strip().splitlines()
                            if err:
                                return [f"Node Example {idx} runtime error: {err[-1][:180]}"]
                        elif exp:
                            got_norm = "\n".join(l.strip() for l in (dproc.get("stdout") or "").splitlines() if l.strip())
                            exp_norm = "\n".join(l.strip() for l in exp.splitlines() if l.strip())
                            if got_norm and got_norm != exp_norm and "already exist" not in problem_text.lower():
                                return [f"Node Example {idx} mismatch: expected={exp_norm!r}, got={got_norm!r}"]
                return []
        suffix = ".mjs" if use_esm else ".js"
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / f"check{suffix}"
            p.write_text(s, encoding="utf-8")
            safe_env = {"PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", "HOME": td, "TMPDIR": td}
            try:
                chk = subprocess.run([node_bin, "--check", str(p)], capture_output=True, text=True, env=safe_env, timeout=3.0)
                if chk.returncode != 0:
                    err = (chk.stderr or chk.stdout or "").strip().splitlines()
                    return [f"JavaScript SyntaxError: {' '.join(err[-3:])[:220]}"]
                samples = _extract_sample_tests(problem_text)
                if samples and lang == "nodejs" and "http.createserver" not in s.lower() and "express(" not in s.lower():
                    for idx, (sin, exp) in enumerate(samples[:2], 1):
                        proc = subprocess.run(
                            [node_bin, str(p)],
                            input=sin + "\n",
                            capture_output=True,
                            text=True,
                            cwd=td,
                            env=safe_env,
                            timeout=2.0,
                        )
                        if proc.returncode != 0:
                            err = (proc.stderr or "").strip().splitlines()
                            if err:
                                return [f"Node Example {idx} runtime error: {err[-1][:180]}"]
                        elif exp:
                            got_norm = "\n".join(l.strip() for l in (proc.stdout or "").splitlines() if l.strip())
                            exp_norm = "\n".join(l.strip() for l in exp.splitlines() if l.strip())
                            if got_norm and got_norm != exp_norm and "already exist" not in problem_text.lower():
                                return [f"Node Example {idx} mismatch: expected={exp_norm!r}, got={got_norm!r}"]
            except Exception:
                pass
        return []
    if lang == "html":
        opens = len(re.findall(r"<(div|section|main|header|footer|ul|ol|table|form|script|style|head|body|html)\b", s, re.I))
        closes = len(re.findall(r"</(div|section|main|header|footer|ul|ol|table|form|script|style|head|body|html)>", s, re.I))
        if opens > 0 and closes == 0:
            return ["HTML appears missing closing tags"]
        return []
    if lang == "css":
        if s.count("{") != s.count("}"):
            return [f"CSS brace mismatch: {{={s.count('{')} vs }}={s.count('}')}"]
        return []
    return []


class VisionAssistant:
    """Analyzes active screen (VLM + Apple Vision OCR fallback) or webcam frame locally."""

    def __init__(self, ollama_host: str = "http://127.0.0.1:11434", text_model: str = "qwen2.5:7b") -> None:
        self.ollama_host = ollama_host
        self.text_model = text_model
        self.latest_webcam_b64: str | None = None

    def set_webcam_frame(self, data_url_or_b64: str) -> None:
        if "," in data_url_or_b64:
            self.latest_webcam_b64 = data_url_or_b64.split(",", 1)[1].strip()
        else:
            self.latest_webcam_b64 = data_url_or_b64.strip()

    async def find_vision_model(self) -> str | None:
        try:
            async with httpx.AsyncClient(timeout=2.5) as client:
                r = await client.get(f"{self.ollama_host}/api/tags")
                if r.status_code != 200:
                    return None
                names = [m.get("name", "") for m in r.json().get("models", [])]
                for prefix in VISION_CANDIDATES:
                    for name in names:
                        if prefix in name.lower():
                            return name
        except Exception:
            pass
        return None

    def _run_mac_ocr(self, image_path: Path) -> str:
        if not MAC_OCR_BIN.exists():
            return ""
        try:
            proc = subprocess.run([str(MAC_OCR_BIN), str(image_path)], capture_output=True, text=True, timeout=5)
            return proc.stdout.strip()[:6000] if proc.returncode == 0 else ""
        except Exception:
            return ""

    async def analyze_image_b64(self, image_b64: str, question: str, ocr_text: str = "") -> dict[str, Any]:
        await ensure_ollama_running(self.ollama_host)
        model = await self.find_vision_model()
        active = _active_app()
        if model:
            prompt = (
                f"Active Mac app: {active}. "
                + (f"Extracted screen text:\n{ocr_text[:2500]}\n\n" if ocr_text else "")
                + f"Answer strictly in 1-3 crisp British English sentences as Jarvis: {question}"
            )
            try:
                async with httpx.AsyncClient(timeout=45.0) as client:
                    resp = await client.post(
                        f"{self.ollama_host}/api/chat",
                        json={
                            "model": model,
                            "stream": False,
                            "messages": [{"role": "user", "content": prompt, "images": [image_b64]}],
                        },
                    )
                    resp.raise_for_status()
                    answer = (resp.json().get("message", {}) or {}).get("content", "").strip()
                    return {"ok": True, "model": model, "ocr_chars": len(ocr_text), "analysis": answer}
            except Exception as exc:
                return {"ok": False, "error": str(exc)}

        if ocr_text:
            try:
                async with httpx.AsyncClient(timeout=45.0) as client:
                    resp = await client.post(
                        f"{self.ollama_host}/api/chat",
                        json={
                            "model": self.text_model,
                            "stream": False,
                            "options": {"temperature": 0.15, "num_predict": 320},
                            "messages": [
                                {
                                    "role": "system",
                                    "content": (
                                        "You are J.A.R.V.I.S. Answer concisely in 1-3 crisp British English sentences, addressing the user as sir. "
                                        "Use ONLY the OCR text captured from the user's Mac screen. If visual diagram details are missing from OCR text, state that clearly."
                                    ),
                                },
                                {
                                    "role": "user",
                                    "content": f"Active App: {active}\n\nScreen Text (Apple Vision OCR):\n{ocr_text}\n\nUser Question: {question}",
                                },
                            ],
                        },
                    )
                    resp.raise_for_status()
                    answer = (resp.json().get("message", {}) or {}).get("content", "").strip()
                    return {"ok": True, "model": f"{self.text_model}+macOS-VisionOCR", "ocr_chars": len(ocr_text), "analysis": answer}
            except Exception as exc:
                return {"ok": False, "error": str(exc), "ocr_preview": ocr_text[:300]}

        return {
            "ok": False,
            "error": (
                "No local vision-language model (e.g. qwen2.5vl:7b) is installed and no screen text was detected."
            ),
        }

    def _capture_and_ocr(
        self,
        window_id: int = 0,
        crop_rect: tuple[int, int, int, int] | None = None,
    ) -> tuple[str, str] | tuple[None, str]:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
            tmp = Path(f.name)
        try:
            cmd = ["screencapture", "-x"]
            if crop_rect and crop_rect[2] >= 200 and crop_rect[3] >= 160:
                rx, ry, rw, rh = [int(v) for v in crop_rect]
                cmd.extend(["-R", f"{rx},{ry},{rw},{rh}"])
            elif int(window_id or 0) > 0:
                cmd.extend(["-o", "-l", str(int(window_id))])
            cmd.append(str(tmp))
            proc = subprocess.run(cmd, timeout=6, check=False)
            if proc.returncode != 0 or not tmp.exists() or tmp.stat().st_size < 100:
                fallback = ["screencapture", "-x"]
                if int(window_id or 0) > 0:
                    fallback.extend(["-o", "-l", str(int(window_id))])
                fallback.append(str(tmp))
                proc2 = subprocess.run(fallback, timeout=6, check=False)
                if proc2.returncode != 0 or not tmp.exists() or tmp.stat().st_size < 100:
                    subprocess.run(["screencapture", "-x", str(tmp)], check=True, timeout=6)
            ocr_text = self._run_mac_ocr(tmp)
            b64 = base64.b64encode(tmp.read_bytes()).decode("ascii")
            return (b64, ocr_text)
        except Exception as exc:
            return (None, f"Screen capture failed: {exc}")
        finally:
            tmp.unlink(missing_ok=True)

    def capture_region_ocr(self, crop_rect: tuple[int, int, int, int]) -> str:
        """Capture and OCR a specific global screen rectangle (e.g. Test Result panel)."""
        _, text = self._capture_and_ocr(window_id=0, crop_rect=crop_rect)
        return text or ""

    def capture_window_file(self, out_path: Path, window_id: int = 0) -> tuple[bool, str]:
        """Capture target window (or main display) into out_path and return OCR text."""
        if sys.platform == "win32":
            from backend.platform_win import capture_screen_to_file

            ok, info = capture_screen_to_file(out_path)
            if not ok:
                return (False, info)
            return (True, "")
        try:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            cmd = ["screencapture", "-x"]
            if int(window_id or 0) > 0:
                cmd.extend(["-o", "-l", str(int(window_id))])
            cmd.append(str(out_path))
            proc = subprocess.run(cmd, timeout=6, check=False)
            if proc.returncode != 0 or not out_path.exists() or out_path.stat().st_size < 100:
                subprocess.run(["screencapture", "-x", str(out_path)], check=True, timeout=6)
            return (True, self._run_mac_ocr(out_path))
        except Exception as exc:
            return (False, str(exc))

    async def inspect_screen(self, question: str = "What is currently shown on screen?", window_id: int = 0) -> dict[str, Any]:
        b64, info = await asyncio.to_thread(self._capture_and_ocr, window_id)
        if b64 is None:
            return {"ok": False, "error": info}
        return await self.analyze_image_b64(b64, question, ocr_text=info)

    async def solve_for_insertion(
        self,
        question: str = "",
        target_app: str | None = None,
        window_id: int = 0,
        ax_text: str = "",
        editor_value: str = "",
        problem_crop_rect: tuple[int, int, int, int] | None = None,
        language_hint: str = "",
    ) -> dict[str, Any]:
        """Solve a coding or web question from the target app problem pane + AX DOM, verify locally, and return raw code/answer."""
        b64, ocr_info = await asyncio.to_thread(self._capture_and_ocr, window_id, problem_crop_rect)
        if b64 is None and not ax_text:
            return {"ok": False, "error": ocr_info}

        await ensure_ollama_running(self.ollama_host)
        active = target_app or _active_app()
        model = await self.find_vision_model()
        sys_instruction = (
            "You solve coding problems and web/quiz questions directly so the answer can be pasted verbatim into the target editor box.\n"
            "STRICT OUTPUT RULES:\n"
            "1. If the screen shows a CODING problem or code editor: output ONLY 100% complete, self-contained valid executable code in the target language.\n"
            "2. Read EVERY line of the Problem Statement, Input Format, Output Format, Constraints, and ALL Examples carefully.\n"
            "3. Every function, class, variable, or stdlib module you reference MUST be defined or imported in your output. Only create a custom exception class if the Problem Statement explicitly asks for one by name. Match exact output formatting, delimiters, spacing, and decimal representation shown in the Examples (e.g. `Rahul,90` has no space after comma; use `{average}` not `:.2f` when standard floating-point output like `60.0` is expected).\n"
            "4. If the problem says 'You do not need to read any input' or 'driver code reads the input and calls your class/function', DO NOT call input() or sys.stdin; define only the requested class/method/function and return values (instead of printing) unless the problem explicitly asks that method to print.\n"
            "5. Always use 4 spaces per indentation level for Python (never tabs). Output ZERO markdown fences (```), ZERO prose explanation, ZERO greetings.\n"
            "6. If the screen shows a short-answer/MCQ/quiz/SQL/terminal question (not a code editor): output ONLY the exact final answer text."
        )
        focused_ax = _focus_problem_text(ax_text, 4400)
        focused_ocr = _focus_problem_text(ocr_info, 3800)
        sections = [f"Active App: {active}"]
        if language_hint:
            sections.append(f"Selected Language: {language_hint}")
        if editor_value:
            sections.append(f"Existing Editor Content:\n{editor_value[:1200]}")
        if focused_ax:
            sections.append(f"Active Question UI Text:\n{focused_ax}")
        if focused_ocr:
            sections.append(f"Problem Panel OCR Text:\n{focused_ocr}")
        sections.append(f"Request: {question or 'Solve the coding or web question on screen.'}")
        user_msg = "\n\n".join(sections)

        raw = ""
        used_model = model or self.text_model
        try:
            async with httpx.AsyncClient(timeout=60.0) as client:
                if model and b64:
                    resp = await client.post(
                        f"{self.ollama_host}/api/chat",
                        json={
                            "model": model,
                            "stream": False,
                            "options": {"temperature": 0.08, "num_predict": 1400},
                            "messages": [
                                {"role": "system", "content": sys_instruction},
                                {"role": "user", "content": user_msg, "images": [b64]},
                            ],
                        },
                    )
                elif ocr_info or ax_text:
                    used_model = f"{self.text_model}+macOS-AX+OCR"
                    resp = await client.post(
                        f"{self.ollama_host}/api/chat",
                        json={
                            "model": self.text_model,
                            "stream": False,
                            "options": {"temperature": 0.08, "num_predict": 1400},
                            "messages": [
                                {"role": "system", "content": sys_instruction},
                                {"role": "user", "content": user_msg},
                            ],
                        },
                    )
                else:
                    return {
                        "ok": False,
                        "error": "No vision model is installed and no readable text was detected on screen.",
                    }
                resp.raise_for_status()
                raw = (resp.json().get("message", {}) or {}).get("content", "").strip()
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

        clean = clean_insertable_answer(raw)
        if not clean:
            return {"ok": False, "error": "Model returned an empty solution."}

        problem_corpus = focused_ocr or focused_ax
        code_lang = _detect_code_language(language_hint, problem_corpus, clean)
        if code_lang in ("python", "nodejs", "javascript", "html", "css"):
            for _ in range(2):
                issues = _run_multi_lang_check(clean, problem_corpus, code_lang)
                if not issues:
                    break
                repaired = await self.repair_python_code(
                    sys_instruction=sys_instruction,
                    context_prompt=user_msg,
                    broken_code=clean,
                    feedback="; ".join(issues),
                    model_name=model or self.text_model,
                    language=code_lang,
                )
                if repaired:
                    clean = repaired

        return {
            "ok": True,
            "model": used_model,
            "language": code_lang,
            "ocr_chars": len(ocr_info or ""),
            "ax_chars": len(ax_text or ""),
            "raw": raw,
            "answer_text": clean,
            "problem_prompt": user_msg,
            "target_app": active,
        }

    async def repair_python_code(
        self,
        context_prompt: str,
        broken_code: str,
        feedback: str,
        sys_instruction: str = "",
        model_name: str | None = None,
        language: str = "",
    ) -> str | None:
        """Ask Ollama to fix failing/erroneous code (Python, Node.js, JS, HTML, CSS, SQL, etc.) given feedback."""
        lang_label = language or _detect_code_language("", context_prompt, broken_code)
        sys_msg = sys_instruction or (
            f"You fix {lang_label or 'programming'} coding solutions cleanly. Output ONLY complete fixed raw executable code, "
            "using clean indentation, zero markdown fences (```), zero explanations."
        )
        repair_prompt = (
            f"{context_prompt}\n\nPrevious solution:\n{broken_code}\n\n"
            f"Execution / Test Result issue:\n{feedback}\n\n"
            "Fix every root cause completely (syntax, imports, APIs, edge cases, exact input order, exact output formatting). "
            "Output ONLY the complete corrected code."
        )
        try:
            async with httpx.AsyncClient(timeout=50.0) as client:
                rep = await client.post(
                    f"{self.ollama_host}/api/chat",
                    json={
                        "model": model_name or self.text_model,
                        "stream": False,
                        "options": {"temperature": 0.05, "num_predict": 1400},
                        "messages": [
                            {"role": "system", "content": sys_msg},
                            {"role": "user", "content": repair_prompt},
                        ],
                    },
                )
                rep.raise_for_status()
                repaired = clean_insertable_answer((rep.json().get("message", {}) or {}).get("content", ""))
                if repaired and (lang_label != "python" or not _check_python_ast(repaired)):
                    return repaired
        except Exception:
            pass
        return None

    @staticmethod
    def _parse_mcq_choice(raw: str, options: list[str]) -> int:
        """Map an LLM MCQ answer string cleanly to the 0-based index of `options`."""
        if not options:
            return 0
        txt = (raw or "").strip()
        if not txt:
            return 0
        low = txt.lower()
        m_num = re.match(r"^[\[\(\s]*([0-9])\b", txt)
        if m_num:
            idx = int(m_num.group(1))
            if 0 <= idx < len(options):
                return idx
        m_let = re.search(r"\b(?:option\s*)?([A-Fa-f])\b", txt)
        if m_let:
            ch = m_let.group(1).upper()
            for i, opt in enumerate(options):
                if re.match(rf"^\s*{re.escape(ch)}(?:\b|[\s.):\-])", opt.strip(), flags=re.IGNORECASE):
                    return i
            ord_idx = ord(ch) - ord("A")
            if 0 <= ord_idx < len(options):
                return ord_idx
        for i, opt in enumerate(options):
            body = re.sub(r"^\s*[A-Za-z][\s.):\-]+", "", opt).strip().lower()
            if body and body in low:
                return i
        return 0

    async def solve_mcq(self, question_text: str, options: list[str]) -> dict[str, Any]:
        """Answer a multiple-choice question (coding/HTML/CSS/Node.js/JS/Python/general) and return 0-based option index."""
        if not options:
            return {"ok": False, "error": "No MCQ options provided."}
        await ensure_ollama_running(self.ollama_host)
        numbered = "\n".join(f"[{i}] {opt}" for i, opt in enumerate(options))
        prompt = f"Question:\n{question_text[:2400]}\n\nOptions:\n{numbered}\n\nRespond with ONLY the single index integer (0..{len(options)-1}) of the correct option."
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    f"{self.ollama_host}/api/chat",
                    json={
                        "model": self.text_model,
                        "stream": False,
                        "options": {"temperature": 0.0, "num_predict": 24},
                        "messages": [
                            {
                                "role": "system",
                                "content": "You solve computer science, web development (HTML, CSS, JavaScript, Node.js), Python, SQL, and aptitude multiple-choice questions accurately. Output ONLY the single 0-based index digit (e.g. 0, 1, 2, or 3) of the strictly correct option.",
                            },
                            {"role": "user", "content": prompt},
                        ],
                    },
                )
                resp.raise_for_status()
                raw = (resp.json().get("message", {}) or {}).get("content", "").strip()
                idx = self._parse_mcq_choice(raw, options)
                return {"ok": True, "index": idx, "option": options[idx], "raw": raw}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    async def inspect_webcam(self, question: str = "What do you see in front of the camera?") -> dict[str, Any]:
        if not self.latest_webcam_b64:
            return {"ok": False, "error": "No webcam frame available yet; enable camera in Holodesk."}
        return await self.analyze_image_b64(self.latest_webcam_b64, question)
