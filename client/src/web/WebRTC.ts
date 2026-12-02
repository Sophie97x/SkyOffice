import Peer from 'peerjs'
import type Network from '../services/Network'
import store from '../stores'
import { setVideoConnected } from '../stores/UserStore'

// PeerJS IDs allow fewer characters than Colyseus session IDs.
export function peerIdForSession(sessionId: string) {
  return sessionId.replace(/[^0-9a-z]/gi, 'G')
}

export default class WebRTC {
  private myPeer: Peer
  private peers = new Map<string, { call: Peer.MediaConnection; video: HTMLVideoElement }>()
  private onCalledPeers = new Map<string, { call: Peer.MediaConnection; video: HTMLVideoElement }>()
  private pendingCalls = new Map<string, {
    call: Peer.MediaConnection
    prompt: HTMLElement
    timeout: number
  }>()
  private callRequests = document.querySelector('.call-requests')
  private videoGrid = document.querySelector('.video-grid')
  private buttonGrid = document.querySelector('.button-grid')
  private myVideo = document.createElement('video')
  private myStream?: MediaStream
  private network: Network
  private mediaButtons: HTMLButtonElement[] = []

  constructor(userId: string, network: Network) {
    const sanitizedId = peerIdForSession(userId)
    this.myPeer = new Peer(sanitizedId)
    this.network = network
    console.log('userId:', userId)
    console.log('sanitizedId:', sanitizedId)
    this.myPeer.on('error', (err) => {
      console.log(err.type)
      console.error(err)
    })

    // mute your own video stream (you don't want to hear yourself)
    this.myVideo.muted = true

    this.myPeer.on('call', (call) => this.requestConsent(call))
  }

  private requestConsent(call: Peer.MediaConnection) {
    const caller = this.network.getIncomingCallPlayer(call.peer)
    if (
      !caller ||
      !this.callRequests ||
      this.pendingCalls.has(call.peer) ||
      this.onCalledPeers.has(call.peer) ||
      this.peers.has(call.peer)
    ) {
      call.close()
      return
    }

    const prompt = document.createElement('div')
    const message = document.createElement('p')
    message.textContent = `Video call from ${caller.name}`
    const privacy = document.createElement('p')
    privacy.textContent = 'Accepting shares your camera and microphone when enabled.'
    const accept = document.createElement('button')
    accept.type = 'button'
    accept.textContent = 'Accept'
    const decline = document.createElement('button')
    decline.type = 'button'
    decline.textContent = 'Decline'
    prompt.append(message, privacy, accept, decline)

    const dismiss = () => {
      if (this.removePendingCall(call)) call.close()
    }
    const timeout = window.setTimeout(dismiss, 30_000)
    this.pendingCalls.set(call.peer, { call, prompt, timeout })
    call.on('close', () => this.removePendingCall(call))
    call.on('error', dismiss)
    decline.addEventListener('click', dismiss)
    accept.addEventListener('click', () => {
      if (!this.removePendingCall(call)) return
      if (this.network.getIncomingCallPlayer(call.peer)?.id !== caller.id) {
        call.close()
        return
      }
      this.answerCall(call)
    })
    this.callRequests.append(prompt)
  }

  private removePendingCall(call: Peer.MediaConnection) {
    const pending = this.pendingCalls.get(call.peer)
    if (pending?.call !== call) return false

    this.pendingCalls.delete(call.peer)
    window.clearTimeout(pending.timeout)
    pending.prompt.remove()
    return true
  }

  private answerCall(call: Peer.MediaConnection) {
    const video = document.createElement('video')
    this.onCalledPeers.set(call.peer, { call, video })
    call.on('stream', (stream) => this.addVideoStream(video, stream))
    call.on('close', () => {
      if (this.onCalledPeers.get(call.peer)?.call === call) {
        this.onCalledPeers.delete(call.peer)
        video.remove()
      }
    })
    call.answer(this.myStream)
  }

  destroy() {
    for (const { call } of this.pendingCalls.values()) {
      this.removePendingCall(call)
      call.close()
    }
    for (const { call, video } of this.onCalledPeers.values()) {
      video.remove()
      call.close()
    }
    this.onCalledPeers.clear()
    for (const { video } of this.peers.values()) video.remove()
    this.peers.clear()
    this.myPeer.destroy()
    this.myStream?.getTracks().forEach((track) => track.stop())
    this.myStream = undefined
    this.myVideo.remove()
    for (const button of this.mediaButtons) button.remove()
    this.mediaButtons = []
  }

  // check if permission has been granted before
  checkPreviousPermission() {
    const permissionName = 'microphone' as PermissionName
    navigator.permissions?.query({ name: permissionName }).then((result) => {
      if (result.state === 'granted') this.getUserMedia(false)
    })
  }

  getUserMedia(alertOnError = true) {
    if (this.myPeer.destroyed || this.myStream) return
    // ask the browser to get user media
    navigator.mediaDevices
      ?.getUserMedia({
        video: true,
        audio: true,
      })
      .then((stream) => {
        if (this.myPeer.destroyed || this.myStream) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        this.myStream = stream
        this.addVideoStream(this.myVideo, this.myStream)
        this.setUpButtons()
        store.dispatch(setVideoConnected(true))
        this.network.videoConnected()
      })
      .catch(() => {
        if (alertOnError && !this.myPeer.destroyed) {
          window.alert('No webcam or microphone found, or permission is blocked')
        }
      })
  }

  // method to call a peer
  connectToNewUser(userId: string) {
    if (this.myStream) {
      const sanitizedId = peerIdForSession(userId)
      if (!this.peers.has(sanitizedId)) {
        console.log('calling', sanitizedId)
        const call = this.myPeer.call(sanitizedId, this.myStream)
        const video = document.createElement('video')
        this.peers.set(sanitizedId, { call, video })

        call.on('stream', (userVideoStream) => {
          this.addVideoStream(video, userVideoStream)
        })

        // on close is triggered manually with deleteVideoStream()
      }
    }
  }

  // method to add new video stream to videoGrid div
  addVideoStream(video: HTMLVideoElement, stream: MediaStream) {
    video.srcObject = stream
    video.playsInline = true
    video.addEventListener('loadedmetadata', () => {
      video.play()
    })
    if (this.videoGrid) this.videoGrid.append(video)
  }

  // method to remove video stream (when we are the host of the call)
  deleteVideoStream(userId: string) {
    const sanitizedId = peerIdForSession(userId)
    if (this.peers.has(sanitizedId)) {
      const peer = this.peers.get(sanitizedId)
      peer?.call.close()
      peer?.video.remove()
      this.peers.delete(sanitizedId)
    }
  }

  // method to remove video stream (when we are the guest of the call)
  deleteOnCalledVideoStream(userId: string) {
    const sanitizedId = peerIdForSession(userId)
    const pending = this.pendingCalls.get(sanitizedId)
    if (pending && this.removePendingCall(pending.call)) pending.call.close()

    const answered = this.onCalledPeers.get(sanitizedId)
    if (answered) {
      this.onCalledPeers.delete(sanitizedId)
      answered.call.close()
      answered.video.remove()
    }
  }

  // method to set up mute/unmute and video on/off buttons
  setUpButtons() {
    const audioButton = document.createElement('button')
    audioButton.innerText = 'Mute'
    audioButton.addEventListener('click', () => {
      if (this.myStream) {
        const audioTrack = this.myStream.getAudioTracks()[0]
        if (audioTrack.enabled) {
          audioTrack.enabled = false
          audioButton.innerText = 'Unmute'
        } else {
          audioTrack.enabled = true
          audioButton.innerText = 'Mute'
        }
      }
    })
    const videoButton = document.createElement('button')
    videoButton.innerText = 'Video off'
    videoButton.addEventListener('click', () => {
      if (this.myStream) {
        const audioTrack = this.myStream.getVideoTracks()[0]
        if (audioTrack.enabled) {
          audioTrack.enabled = false
          videoButton.innerText = 'Video on'
        } else {
          audioTrack.enabled = true
          videoButton.innerText = 'Video off'
        }
      }
    })
    this.mediaButtons = [audioButton, videoButton]
    this.buttonGrid?.append(audioButton, videoButton)
  }
}
