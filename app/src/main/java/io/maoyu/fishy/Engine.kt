package io.maoyu.fishy

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * 常驻 Stockfish 子进程：一个 UCI 管道 + 一把锁，串行处理分析和走子。
 * 可执行文件来自 APK 的 lib/arm64-v8a/libstockfish.so（只能从 nativeLibraryDir 执行）。
 * 猫羽bot
 */
class Engine(private val context: Context) {

    companion object {
        const val ENGINE_LIB = "libstockfish.so"
        const val THREADS = 2
        private const val HASH_MB = 64
    }

    private var process: Process? = null
    private var writer: BufferedWriter? = null
    private val lines = LinkedBlockingQueue<String>()
    private val lock = Any()

    @Volatile
    var name: String = "Stockfish"
        private set

    @Volatile
    var error: String? = null
        private set

    @Volatile
    var ready: Boolean = false
        private set

    fun bootAsync() {
        Thread({ boot() }, "fishy-engine-boot").apply { isDaemon = true }.start()
    }

    private fun boot() {
        try {
            val bin = File(context.applicationInfo.nativeLibraryDir, ENGINE_LIB)
            if (!bin.isFile) {
                error = "引擎文件不存在：$ENGINE_LIB"
                return
            }
            val proc = ProcessBuilder(bin.absolutePath)
                .directory(context.filesDir)
                .redirectErrorStream(false)
                .start()
            process = proc
            writer = BufferedWriter(OutputStreamWriter(proc.outputStream, Charsets.UTF_8))
            Thread({ readLoop(proc) }, "fishy-engine-reader").apply { isDaemon = true }.start()

            send("uci")
            val banner = collectUntil({ it == "uciok" }, 10_000)
            banner.firstOrNull { it.startsWith("id name ") }
                ?.let { name = it.removePrefix("id name ").trim() }

            send("setoption name Threads value $THREADS")
            send("setoption name Hash value $HASH_MB")
            send("isready")
            collectUntil({ it == "readyok" }, 10_000)
            ready = true
        } catch (t: Throwable) {
            error = "引擎启动失败：${t.message ?: t.javaClass.simpleName}"
        }
    }

    private fun readLoop(proc: Process) {
        try {
            val reader = BufferedReader(InputStreamReader(proc.inputStream, Charsets.UTF_8))
            while (true) {
                val line = reader.readLine() ?: break
                lines.put(line)
            }
        } catch (_: Throwable) {
            // 进程被关掉时会走到这里，正常
        }
    }

    private fun send(cmd: String) {
        val w = writer ?: throw IllegalStateException(error ?: "引擎未就绪")
        w.write(cmd)
        w.write("\n")
        w.flush()
    }

    private fun collectUntil(stop: (String) -> Boolean, timeoutMs: Long): List<String> {
        val out = ArrayList<String>()
        val deadline = System.currentTimeMillis() + timeoutMs
        while (true) {
            val remain = deadline - System.currentTimeMillis()
            if (remain <= 0) break
            val line = lines.poll(remain, TimeUnit.MILLISECONDS) ?: break
            out.add(line)
            if (stop(line)) break
        }
        return out
    }

    private fun drain() {
        while (lines.poll() != null) {
            // 丢掉上一次残留的输出
        }
    }

    private fun requireReady(): BufferedWriter {
        writer ?: throw IllegalStateException(error ?: "引擎未就绪")
        if (!ready) throw IllegalStateException(error ?: "引擎还在启动")
        return writer!!
    }

    /** 分析局面，返回 {engine, depth, bestmove, lines:[{multipv,depth,score,pv}]} */
    fun analyze(fen: String, depth: Int, multipv: Int): JSONObject {
        val w = requireReady()
        val d = depth.coerceIn(1, 40)
        val mp = multipv.coerceIn(1, 5)

        val best = sortedMapOf<Int, JSONObject>()
        var bestmove: String? = null

        synchronized(lock) {
            drain()
            w.write("setoption name Skill Level value 20\n")
            w.write("setoption name MultiPV value $mp\n")
            w.write("position fen $fen\n")
            w.write("go depth $d\n")
            w.flush()

            val deadline = System.currentTimeMillis() + 45_000
            while (true) {
                val remain = deadline - System.currentTimeMillis()
                if (remain <= 0) {
                    runCatching { send("stop") }
                    break
                }
                val line = lines.poll(remain, TimeUnit.MILLISECONDS)
                if (line == null) {
                    runCatching { send("stop") }
                    break
                }
                if (line.startsWith("bestmove")) {
                    bestmove = line.split(" ").getOrNull(1)
                    break
                }
                if (!line.startsWith("info")) continue
                val tok = line.split(WHITESPACE)
                val pvIdx = tok.indexOf("pv")
                val si = tok.indexOf("score")
                if (pvIdx < 0 || si < 0 || si + 2 >= tok.size) continue
                val scoreValue = tok[si + 2].toIntOrNull() ?: continue
                val mi = tok.indexOf("multipv")
                val di = tok.indexOf("depth")
                val idx = if (mi >= 0 && mi + 1 < tok.size) tok[mi + 1].toIntOrNull() ?: 1 else 1
                val dd = if (di >= 0 && di + 1 < tok.size) tok[di + 1].toIntOrNull() ?: 0 else 0
                val prev = best[idx]
                if (prev == null || dd >= prev.optInt("depth", -1)) {
                    best[idx] = JSONObject()
                        .put("multipv", idx)
                        .put("depth", dd)
                        .put("score", JSONObject().put("type", tok[si + 1]).put("value", scoreValue))
                        .put("pv", JSONArray(tok.subList(pvIdx + 1, tok.size)))
                }
            }
        }

        val arr = JSONArray()
        for (key in best.keys) arr.put(best[key])
        if (bestmove == null || bestmove == "(none)") {
            bestmove = arr.optJSONObject(0)
                ?.optJSONArray("pv")
                ?.optString(0)
                ?.takeIf { it.isNotEmpty() }
        }
        return JSONObject()
            .put("engine", name)
            .put("depth", d)
            .put("bestmove", bestmove ?: JSONObject.NULL)
            .put("lines", arr)
    }

    /** 对战走子：限时或限层，用完把 Skill Level 恢复成 20 */
    fun bestMove(fen: String, skill: Int, movetime: Int?, depth: Int?): JSONObject {
        val w = requireReady()
        val sk = skill.coerceIn(0, 20)
        val go: String
        if (depth != null) {
            val dd = depth.coerceIn(1, 30)
            go = "go depth $dd"
        } else {
            val mt = (movetime ?: 600).coerceIn(20, 5000)
            go = "go movetime $mt"
        }

        var best: String? = null
        var score: JSONObject? = null
        var reached = 0

        synchronized(lock) {
            drain()
            w.write("setoption name Skill Level value $sk\n")
            w.write("position fen $fen\n")
            w.write("$go\n")
            w.flush()

            val deadline = System.currentTimeMillis() + 60_000
            while (true) {
                val remain = deadline - System.currentTimeMillis()
                if (remain <= 0) {
                    runCatching { send("stop") }
                    break
                }
                val line = lines.poll(remain, TimeUnit.MILLISECONDS)
                if (line == null) {
                    runCatching { send("stop") }
                    break
                }
                if (line.startsWith("bestmove")) {
                    best = line.split(" ").getOrNull(1)
                    break
                }
                if (!line.startsWith("info")) continue
                val tok = line.split(WHITESPACE)
                val di = tok.indexOf("depth")
                if (di >= 0 && di + 1 < tok.size) {
                    tok[di + 1].toIntOrNull()?.let { if (it > reached) reached = it }
                }
                val si = tok.indexOf("score")
                if (si >= 0 && si + 2 < tok.size && tok.contains("pv")) {
                    val v = tok[si + 2].toIntOrNull()
                    if (v != null) score = JSONObject().put("type", tok[si + 1]).put("value", v)
                }
            }
            runCatching {
                w.write("setoption name Skill Level value 20\n")
                w.flush()
            }
        }

        val out = JSONObject()
            .put("bestmove", if (best == null || best == "(none)") JSONObject.NULL else best)
            .put("score", score ?: JSONObject.NULL)
            .put("skill", sk)
            .put("reached", reached)
        if (depth != null) {
            out.put("depth", depth.coerceIn(1, 30))
        } else {
            out.put("movetime", (movetime ?: 600).coerceIn(20, 5000))
        }
        return out
    }

    fun shutdown() {
        runCatching { writer?.write("quit\n"); writer?.flush() }
        runCatching { process?.destroy() }
    }
}

private val WHITESPACE = Regex("\\s+")
