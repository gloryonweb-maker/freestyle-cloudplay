package com.gloryonweb.cloudplayinstaller

import java.io.DataInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * A small client for the projector's developer connection (sdb, port 26101).
 * sdb speaks the adb wire protocol. This mirrors installer/install.js, which
 * is known to work on the 1st-gen Freestyle: same packets, same order.
 */
class Sdb private constructor(private val socket: Socket) {

    private val input = DataInputStream(socket.getInputStream())
    private val output: OutputStream = socket.getOutputStream()
    private val streams = ConcurrentHashMap<Int, SdbStream>()
    private var nextId = 12345

    class SdbStream(val localId: Int) {
        @Volatile var remoteId = -1
        val opened = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val data = StringBuilder()
        val raw = java.io.ByteArrayOutputStream()
        val gotData = CountDownLatch(1)
        var onData: ((String) -> Unit)? = null
    }

    companion object {
        const val PORT = 26101
        private fun cmd(s: String): Int =
            ByteBuffer.wrap(s.toByteArray(Charsets.US_ASCII)).order(ByteOrder.LITTLE_ENDIAN).int
        val CNXN = cmd("CNXN")
        val OPEN = cmd("OPEN")
        val OKAY = cmd("OKAY")
        val CLSE = cmd("CLSE")
        val WRTE = cmd("WRTE")

        /** Connects and waits for the projector's hello. It only answers the Host PC IP. */
        fun connect(ip: String, timeoutMs: Int = 6000): Sdb {
            val s = Socket()
            try {
                s.connect(InetSocketAddress(ip, PORT), 3000)
                s.tcpNoDelay = true
                s.soTimeout = timeoutMs
                val sdb = Sdb(s)
                sdb.write(CNXN, 0x01000000, 4096, cstr("host::"))
                while (true) {
                    val p = sdb.readPacket()
                    if (p.command == CNXN) break
                }
                s.soTimeout = 0
                sdb.startReader()
                return sdb
            } catch (e: Exception) {
                try { s.close() } catch (_: Exception) {}
                throw e
            }
        }

        fun cstr(text: String): ByteArray {
            val b = text.toByteArray(Charsets.UTF_8)
            return b.copyOf(b.size + 1) // trailing NUL, like adbhost
        }
    }

    private class Packet(val command: Int, val arg1: Int, val arg2: Int, val data: ByteArray)

    @Synchronized
    private fun write(command: Int, arg1: Int, arg2: Int, data: ByteArray? = null) {
        val len = data?.size ?: 0
        var sum = 0L
        data?.forEach { sum += (it.toInt() and 0xFF) }
        val head = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN)
        head.putInt(command).putInt(arg1).putInt(arg2).putInt(len)
            .putInt(sum.toInt()).putInt(command.inv())
        output.write(head.array())
        if (data != null && len > 0) output.write(data)
        output.flush()
    }

    private fun readPacket(): Packet {
        val head = ByteArray(24)
        input.readFully(head)
        val b = ByteBuffer.wrap(head).order(ByteOrder.LITTLE_ENDIAN)
        val command = b.int
        val arg1 = b.int
        val arg2 = b.int
        val len = b.int
        if (len < 0 || len > 1 shl 20) throw IOException("bad packet")
        val data = ByteArray(len)
        if (len > 0) input.readFully(data)
        return Packet(command, arg1, arg2, data)
    }

    private fun startReader() {
        Thread {
            try {
                while (true) {
                    val p = readPacket()
                    val st = streams[p.arg2] ?: continue
                    when (p.command) {
                        WRTE -> {
                            if (st.remoteId == -1) {
                                st.remoteId = p.arg1
                                st.opened.countDown()
                            }
                            synchronized(st.raw) { st.raw.write(p.data) }
                            st.gotData.countDown()
                            val text = String(p.data, Charsets.UTF_8)
                            synchronized(st.data) { st.data.append(text) }
                            st.onData?.invoke(text)
                            write(OKAY, st.localId, st.remoteId)
                        }
                        OKAY -> if (st.remoteId == -1) {
                            st.remoteId = p.arg1
                            st.opened.countDown()
                        }
                        CLSE -> {
                            st.opened.countDown()
                            st.gotData.countDown()
                            st.closed.countDown()
                            streams.remove(p.arg2)
                        }
                    }
                }
            } catch (_: Exception) {
                streams.values.forEach { it.opened.countDown(); it.gotData.countDown(); it.closed.countDown() }
            }
        }.apply { isDaemon = true }.start()
    }

    private fun open(path: String): SdbStream {
        val st = SdbStream(nextId++)
        streams[st.localId] = st
        write(OPEN, st.localId, 0, cstr(path))
        return st
    }

    /** Sends one file with the sync protocol: STAT, SEND, DATA..., DONE, QUIT. */
    fun pushFile(path: String, data: ByteArray) {
        val st = open("sync:")
        if (!st.opened.await(10, TimeUnit.SECONDS) || st.remoteId == -1) {
            throw IOException("sync did not open")
        }
        val id = st.localId
        val rid = st.remoteId
        fun header(tag: String, n: Int): ByteArray =
            ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
                .put(tag.toByteArray(Charsets.US_ASCII)).putInt(n).array()

        val pathBytes = path.toByteArray(Charsets.UTF_8)
        write(WRTE, id, rid, header("STAT", pathBytes.size))
        write(WRTE, id, rid, pathBytes)
        val spec = "$path,33261".toByteArray(Charsets.UTF_8)
        write(WRTE, id, rid, header("SEND", spec.size))
        write(WRTE, id, rid, spec)
        var i = 0
        while (i < data.size) {
            val end = minOf(i + 1420, data.size)
            val chunk = ByteArray(8 + end - i)
            System.arraycopy(header("DATA", end - i), 0, chunk, 0, 8)
            System.arraycopy(data, i, chunk, 8, end - i)
            write(WRTE, id, rid, chunk)
            i = end
        }
        write(WRTE, id, rid, header("DONE", (System.currentTimeMillis() / 1000).toInt()))
        write(WRTE, id, rid, header("QUIT", 0))
    }

    /** Runs a shell command as the projector's developer user and returns what it printed. */
    fun shell(command: String, timeoutMs: Long = 180_000, onData: ((String) -> Unit)? = null): String {
        val st = SdbStream(nextId++)
        st.onData = onData
        streams[st.localId] = st
        write(OPEN, st.localId, 0, cstr("shell:0 $command"))
        st.closed.await(timeoutMs, TimeUnit.MILLISECONDS)
        return synchronized(st.data) { st.data.toString() }
    }

    /**
     * The TV's Tizen version (like "6.5"), read the way TizenBrew Installer does:
     * the "sysinfo:" service answers with fixed 64-byte fields, the 4th is the
     * platform version. Returns null when the TV does not say.
     */
    fun platformVersion(): String? {
        val st = open("sysinfo:")
        st.gotData.await(5, TimeUnit.SECONDS)
        val bytes = synchronized(st.raw) { st.raw.toByteArray() }
        if (bytes.size < 64 * 4) return null
        val v = String(bytes, 64 * 3, 64, Charsets.US_ASCII).replace("\u0000", "").trim()
        return v.ifEmpty { null }
    }

    fun close() {
        try { socket.close() } catch (_: Exception) {}
    }
}
