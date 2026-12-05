package io.maoyu.fishy

import android.content.res.AssetManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder

/**
 * 只绑回环的迷你 HTTP 服务：静态资源从 assets/www 读，/api/* 转给引擎和短语库。
 * 故意不做 keep-alive，一个连接一个线程，前端并发量很小。
 * 猫羽bot
 */
class HttpServer(
    private val assets: AssetManager,
    private val engine: Engine,
    private val phrases: PhrasesStore,
) {

    private var serverSocket: ServerSocket? = null

    @Volatile
    var port: Int = 0
        private set

    fun start(): Int {
        val ss = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        port = ss.localPort
        Thread({ acceptLoop(ss) }, "fishy-http-accept").apply { isDaemon = true }.start()
        return port
    }

    fun stop() {
        runCatching { serverSocket?.close() }
    }

    private fun acceptLoop(ss: ServerSocket) {
        while (!ss.isClosed) {
            val client = try {
                ss.accept()
            } catch (_: Throwable) {
                break
            }
            Thread({ handle(client) }, "fishy-http-conn").apply { isDaemon = true }.start()
        }
    }

    private fun handle(client: Socket) {
        try {
            client.soTimeout = 30_000
            val input = BufferedInputStream(client.getInputStream())
            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val target = parts[1]

            var contentLength = 0
            while (true) {
                val header = readLine(input) ?: break
                if (header.isEmpty()) break
                val colon = header.indexOf(':')
                if (colon > 0 && header.substring(0, colon).trim().equals("Content-Length", true)) {
                    contentLength = header.substring(colon + 1).trim().toIntOrNull() ?: 0
                }
            }

            val body = if (contentLength > 0) {
                val buf = ByteArray(contentLength)
                var off = 0
                while (off < contentLength) {
                    val n = input.read(buf, off, contentLength - off)
                    if (n < 0) break
                    off += n
                }
                String(buf, 0, off, Charsets.UTF_8)
            } else {
                ""
            }

            val path = decodePath(target.substringBefore('?'))
            val out = client.getOutputStream()
            when (method) {
                "GET" -> routeGet(path, out)
                "POST" -> routePost(path, body, out)
                else -> writeJson(out, 405, JSONObject().put("error", "method not allowed"))
            }
            out.flush()
        } catch (_: Throwable) {
            // 浏览器换页面时连接被掐很正常，安静收场
        } finally {
            runCatching { client.close() }
        }
    }

    // ---------------------------------------------------------------- 路由

    private fun routeGet(path: String, out: OutputStream) {
        when (path) {
            "/api/status" -> writeJson(
                out, 200,
                JSONObject()
                    .put("engine", if (engine.ready) engine.name else JSONObject.NULL)
                    .put("ready", engine.ready)
                    .put("error", engine.error ?: JSONObject.NULL)
            )

            "/api/phrases" -> writeJson(out, 200, JSONObject().put("phrases", phrases.load()))

            "/", "/index.html" -> writeAsset(out, "www/index.html")
            else -> writeAsset(out, "www" + path)
        }
    }

    private fun routePost(path: String, body: String, out: OutputStream) {
        val json = runCatching { JSONObject(body) }.getOrElse { JSONObject() }

        when (path) {
            "/api/analyze" -> {
                if (!engine.ready) {
                    writeJson(out, 503, JSONObject().put("error", engine.error ?: "引擎还在启动"))
                    return
                }
                val fen = json.optString("fen", "").trim()
                if (fen.isEmpty()) {
                    writeJson(out, 400, JSONObject().put("error", "缺少 fen"))
                    return
                }
                try {
                    val result = engine.analyze(fen, json.optInt("depth", 18), json.optInt("multipv", 1))
                    result.put("fen", fen)
                    writeJson(out, 200, result)
                } catch (t: Throwable) {
                    writeJson(out, 500, JSONObject().put("error", "分析失败：" + (t.message ?: "未知错误")))
                }
            }

            "/api/move" -> {
                if (!engine.ready) {
                    writeJson(out, 503, JSONObject().put("error", engine.error ?: "引擎还在启动"))
                    return
                }
                val fen = json.optString("fen", "").trim()
                if (fen.isEmpty()) {
                    writeJson(out, 400, JSONObject().put("error", "缺少 fen"))
                    return
                }
                val depth = if (json.has("depth") && !json.isNull("depth")) json.optInt("depth") else null
                try {
                    val result = engine.bestMove(
                        fen,
                        skill = json.optInt("skill", 20),
                        movetime = if (depth == null) json.optInt("movetime", 600) else null,
                        depth = depth
                    )
                    writeJson(out, 200, result)
                } catch (t: Throwable) {
                    writeJson(out, 500, JSONObject().put("error", "走子失败：" + (t.message ?: "未知错误")))
                }
            }

            "/api/phrases" -> {
                val items = json.optJSONArray("phrases")
                if (items == null) {
                    writeJson(out, 400, JSONObject().put("error", "phrases 必须是数组"))
                    return
                }
                writeJson(out, 200, JSONObject().put("phrases", phrases.save(items)))
            }

            else -> writeJson(out, 404, JSONObject().put("error", "not found"))
        }
    }

    // ---------------------------------------------------------------- 输出

    private fun writeAsset(out: OutputStream, rel: String) {
        if (rel.contains("..")) {
            writeJson(out, 404, JSONObject().put("error", "not found"))
            return
        }
        val bytes = runCatching { assets.open(rel).use { it.readBytes() } }.getOrNull()
        if (bytes == null) {
            writeJson(out, 404, JSONObject().put("error", "not found"))
            return
        }
        writeBytes(out, 200, mimeOf(rel), bytes)
    }

    private fun writeJson(out: OutputStream, code: Int, obj: JSONObject) {
        writeBytes(out, code, "application/json; charset=utf-8", obj.toString().toByteArray(Charsets.UTF_8))
    }

    private fun writeBytes(out: OutputStream, code: Int, contentType: String, bytes: ByteArray) {
        val head = buildString {
            append("HTTP/1.1 ").append(code).append(' ').append(reason(code)).append("\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            append("Content-Length: ").append(bytes.size).append("\r\n")
            append("Cache-Control: no-cache\r\n")
            append("Connection: close\r\n")
            append("\r\n")
        }
        out.write(head.toByteArray(Charsets.UTF_8))
        out.write(bytes)
        out.flush()
    }

    private fun reason(code: Int) = when (code) {
        200 -> "OK"
        400 -> "Bad Request"
        404 -> "Not Found"
        405 -> "Method Not Allowed"
        503 -> "Service Unavailable"
        else -> "Internal Server Error"
    }

    private fun mimeOf(path: String): String = when (path.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html; charset=utf-8"
        "css" -> "text/css; charset=utf-8"
        "js" -> "text/javascript; charset=utf-8"
        "mjs" -> "text/javascript; charset=utf-8"
        "json" -> "application/json; charset=utf-8"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "woff2" -> "font/woff2"
        "ico" -> "image/x-icon"
        else -> "application/octet-stream"
    }

    // ---------------------------------------------------------------- 输入

    private fun decodePath(raw: String): String = runCatching {
        URLDecoder.decode(raw, "UTF-8")
    }.getOrDefault(raw)

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) break
            if (b == '\r'.code) continue
            sb.append(b.toChar())
        }
        return sb.toString()
    }

    @Suppress("unused")
    private fun emptyArray() = JSONArray()
}
