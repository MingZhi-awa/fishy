package io.maoyu.fishy

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * 快捷短语的落盘存储：filesDir/phrases.json，写的时候先写临时文件再替换，
 * 保持和 Termux 版 server.py 一样的数据格式。  猫羽bot
 */
class PhrasesStore(context: Context) {

    private val file = File(context.filesDir, "phrases.json")
    private val lock = Any()

    private fun defaults(): JSONArray = JSONArray().apply {
        put(phrase("p_hint", "给我一手最好的", 16, 1))
        put(phrase("p_lines", "三条线一起看", 18, 3))
        put(phrase("p_quick", "快评一下", 10, 1))
        put(phrase("p_deep", "认真想 22 层", 22, 2))
    }

    private fun phrase(id: String, label: String, depth: Int, multipv: Int) = JSONObject()
        .put("id", id)
        .put("label", label)
        .put("depth", depth)
        .put("multipv", multipv)

    fun load(): JSONArray = synchronized(lock) {
        runCatching {
            val arr = JSONArray(file.readText(Charsets.UTF_8))
            if (arr.length() > 0) return arr
        }
        val fresh = defaults()
        save(fresh)
        fresh
    }

    fun save(items: JSONArray): JSONArray = synchronized(lock) {
        val clean = JSONArray()
        for (i in 0 until items.length()) {
            val raw = items.optJSONObject(i) ?: continue
            val label = raw.optString("label", "").trim().take(40)
            if (label.isEmpty()) continue
            val depth = raw.optInt("depth", 18).coerceIn(1, 40)
            val multipv = raw.optInt("multipv", 1).coerceIn(1, 5)
            val id = raw.optString("id", "").ifBlank { "p_" + UUID.randomUUID().toString().replace("-", "").take(10) }
            clean.put(
                phrase(id.take(40), label, depth, multipv)
            )
        }
        val tmp = File(file.parentFile, "phrases.json.tmp")
        tmp.writeText(clean.toString(2), Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.writeText(clean.toString(2), Charsets.UTF_8)
            tmp.delete()
        }
        clean
    }
}
