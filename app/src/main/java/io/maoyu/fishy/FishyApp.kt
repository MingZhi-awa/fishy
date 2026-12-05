package io.maoyu.fishy

import android.app.Application

/**
 * 引擎和服务活得比 Activity 久：转屏、切后台回来都不用重启引擎。
 * 猫羽bot
 */
class FishyApp : Application() {

    lateinit var engine: Engine
        private set

    lateinit var phrases: PhrasesStore
        private set

    lateinit var http: HttpServer
        private set

    var serverPort: Int = 0
        private set

    override fun onCreate() {
        super.onCreate()
        engine = Engine(this)
        phrases = PhrasesStore(this)
        http = HttpServer(assets, engine, phrases)
        serverPort = http.start()
        engine.bootAsync()
    }
}
