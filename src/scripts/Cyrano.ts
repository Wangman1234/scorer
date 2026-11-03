/**
 * Copyright 2025 Scorer
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { defaultFencerStatus, fencerEqual } from "@/scripts/Functions.ts";
import { CyranoMessage } from "@/scripts/CyranoMessage.ts";
import type { CorrectFencerStatus, CorrectStatus } from "@/scripts/Types.ts";
import { isEmpty, min, omit } from "underscore";
import { useSettingsStore } from "@/stores/settings.ts";
import { useNavStore } from "@/stores/nav.ts";
import { type MaybeRefOrGetter, toValue } from "vue";

export class Cyrano {
  settings = useSettingsStore();
  nav = useNavStore();

  matches: MaybeRefOrGetter<
    Record<number | "", [CorrectFencerStatus, CorrectFencerStatus]>
  >;
  status: MaybeRefOrGetter<[CorrectStatus]>;
  match: MaybeRefOrGetter<[CorrectFencerStatus, CorrectFencerStatus]>;
  cyranoMatch: MaybeRefOrGetter<CyranoMessage>;
  $reset: () => void;

  socket: UDPSocket;
  readab?: ReadableStream;
  writeab?: WritableStream;
  reader?: ReadableStreamDefaultReader;
  writer?: WritableStreamDefaultWriter;
  decoder = new TextDecoder();
  encoder = new TextEncoder();
  nak = false;
  sendingData = false;
  knowList = 1;
  prev = 0;
  prevDisp = new CyranoMessage("|EFP1|HELLO|0|0|%|");
  cyranoState = "Waiting";
  cyranoOut = "";
  skipped: [string, string][] = [];

  constructor(
    matches: MaybeRefOrGetter<
      Record<number | "", [CorrectFencerStatus, CorrectFencerStatus]>
    >,
    status: MaybeRefOrGetter<[CorrectStatus]>,
    match: MaybeRefOrGetter<[CorrectFencerStatus, CorrectFencerStatus]>,
    cyranoMatch: MaybeRefOrGetter<CyranoMessage>,
    $reset: () => void,
  ) {
    this.matches = matches;
    this.match = match;
    this.status = status;
    this.$reset = $reset;
    this.cyranoMatch = cyranoMatch;
    this.socket = new UDPSocket({
      localAddress: "0.0.0.0",
      localPort: this.settings.cyranoOptions.port,
    });
    if (!this.socket) {
      this.cyranoLog("startCyrano", "Socket not connected");
      return;
    }
    if (!this.settings.cyranoOptions.replayMode) {
      this.$reset();
      toValue(this.status)[0].state = "W";
    }
  }
  async startCyrano() {
    const { readable, writable } = await this.socket.opened;
    this.readab = readable;
    this.writeab = writable;
    this.reader = this.readab.getReader();
    this.writer = this.writeab.getWriter();
    console.log("startCyrano");
    if (this.settings.cyranoOptions.replayMode) {
      this.sendingData = true;
      this.cyranoState = "Bout";
      this.settings.cyranoOptions.protocol = "EFP1.1";
      new Promise((res, rej) => this.writeRepeat(res, rej)).catch((reason) => {
        console.log(reason);
      });
    } else
      new Promise((res, rej) => this.runner(res, rej, "NEXT")).catch(
        (reason) => {
          console.log(reason);
        },
      );
  }
  async stopCyrano(resolve: (value?: any) => void) {
    this.writer?.releaseLock();
    this.reader?.releaseLock();
    await this.socket.close();
    this.sendingData = false;
    this.cyranoState = "Closed";
    if (!this.settings.cyranoOptions.replayMode) {
      this.settings.settings.rounds = 1;
      this.settings.settings.maxScore = 5;
      toValue(this.matches)[""] = [
        defaultFencerStatus(),
        defaultFencerStatus(),
      ];
      toValue(this.status)[0].match = "";
    }
    this.cyranoLog("stopCyrano", "finished");
    resolve();
  }
  async runner(
    resolve: (value?: any) => void,
    reject: (reason?: any) => void,
    msg: "NEXT" | "PREV" | "INFO" | "" = "",
  ) {
    try {
      if (msg !== "") {
        await this.write(msg, "runner");
      }
      this.cyranoLog(String(this.knowList), "waiting for message");
      const cyranoMsg = await this.read(this.cyranoState);
      if (cyranoMsg === true) {
        return reject("message doesn't exist");
      }
      console.log(cyranoMsg);
      this.settings.cyranoOptions.protocol = cyranoMsg.protocol;
      msg = this.tester(reject, cyranoMsg, msg);
      console.log(msg);
    } catch (error) {
      if (this.cyranoState === "Closed") {
        return reject("Cyrano ended");
      }
      await new Promise((resolve) => setTimeout(resolve, 100, ""));
      if (toValue(this.status)[0].state === "E") {
        msg = "INFO";
      } else if (this.cyranoState === "Skipped") {
        msg = "PREV";
      } else {
        msg = "";
      }
    }
    await this.runner(resolve, reject, msg).catch((reason) =>
      console.log(reason),
    );
  }
  tester(
    _reject: (reason?: any) => void,
    cyranoMsg: CyranoMessage,
    prev: "NEXT" | "PREV" | "INFO" | "",
  ): "NEXT" | "PREV" | "INFO" | "" {
    if (this.nak) return "";
    switch (this.cyranoState) {
      case "Waiting":
      case "No Bouts":
        if (cyranoMsg.com === "HELLO") {
          this.settings.settings.compe = cyranoMsg.compe;
          this.settings.settings.piste = cyranoMsg.piste;
          if (prev === "NEXT" || prev === "PREV") {
            return "";
          }
          return "NEXT";
        }
        if (cyranoMsg.com !== "DISP" || cyranoMsg.status.poultab === "") break;
        // Listing bouts
        if (this.knowList !== 0) {
          if (cyranoMsg.status.poultab === "X") {
            this.knowList = -1;
            return "PREV";
          }
          if (
            typeof toValue(this.matches)[cyranoMsg.status.match] === "undefined"
          ) {
            toValue(this.matches)[cyranoMsg.status.match] = [
              defaultFencerStatus(),
              defaultFencerStatus(),
            ];
          }
          const mat = toValue(this.matches)[cyranoMsg.status.match] ?? [
            defaultFencerStatus(),
            defaultFencerStatus(),
          ];
          if (
            !(
              fencerEqual(mat[0], cyranoMsg.leftfencer) &&
              fencerEqual(mat[1], cyranoMsg.rightfencer)
            )
          ) {
            console.log(this.knowList, "not equal");
            console.log(mat[0], mat[1]);
            mat[0] = cyranoMsg.leftfencer as CorrectFencerStatus;
            mat[1] = cyranoMsg.rightfencer as CorrectFencerStatus;
            if (this.knowList < 0) this.knowList = -2;
          } else if (
            cyranoMsg.status.match ===
            Number(min(Object.keys(omit(toValue(this.matches), ""))))
          ) {
            if (cyranoMsg.status.match === this.prev) {
              if (this.knowList === -2) this.knowList = 1;
              else this.knowList = 0;
              this.prev = 0;
              console.log("knowList", this.knowList);
            } else {
              this.prev = cyranoMsg.status.match;
            }
          }
          if (this.knowList > 0) return "NEXT";
          return "PREV";
        }
        // No longer listing bouts
        if (cyranoMsg.status.poultab === "X") {
          if (isEmpty(this.skipped)) {
            if (this.cyranoState === "No Bouts") break;
            this.cyranoState = "No Bouts";
            this.nav.page = "tournament";
            this.nav.menu = true;
            return "PREV";
          }
          this.skipped = [];
          this.knowList = 1;
          return "PREV";
        }
        // Read display ended bout
        if (
          cyranoMsg.status.state === "E" ||
          cyranoMsg.leftfencer.status !== "U" ||
          cyranoMsg.rightfencer.status !== "U" ||
          this.skipped.includes([
            cyranoMsg.leftfencer.fencer.id,
            cyranoMsg.rightfencer.fencer.id,
          ]) ||
          this.skipped.includes([
            cyranoMsg.rightfencer.fencer.id,
            cyranoMsg.leftfencer.fencer.id,
          ])
        ) {
          if (
            typeof toValue(this.matches)[cyranoMsg.status.match] === "undefined"
          ) {
            toValue(this.matches)[cyranoMsg.status.match] = [
              defaultFencerStatus(),
              defaultFencerStatus(),
            ];
          }
          const mat = toValue(this.matches)[cyranoMsg.status.match] ?? [
            defaultFencerStatus(),
            defaultFencerStatus(),
          ];
          if (
            !(
              fencerEqual(mat[0], cyranoMsg.leftfencer) &&
              fencerEqual(mat[1], cyranoMsg.rightfencer)
            )
          ) {
            mat[0] = cyranoMsg.leftfencer as CorrectFencerStatus;
            mat[1] = cyranoMsg.rightfencer as CorrectFencerStatus;
          }
          return "NEXT";
        }
        this.set(cyranoMsg);
        // MatchList not correct
        if (
          !(
            fencerEqual(toValue(this.match)[0], cyranoMsg.leftfencer) &&
            fencerEqual(toValue(this.match)[1], cyranoMsg.rightfencer)
          )
        ) {
          console.log("0 fencer not equal");
          console.log(toValue(this.match)[0], toValue(this.match)[1]);
          this.$reset();
          this.cyranoState = "Waiting";
          this.knowList = 1;
          return "PREV";
        }
        toValue(this.status)[0].stopwatch = this.settings.settings.maxTime;
        this.nav.page = "bout";
        this.nav.menu = true;
        this.cyranoState = "Bout";
        this.prevDisp = cyranoMsg;
        this.bout().then();
        break;
      case "Bout":
        if (cyranoMsg.com === "HELLO") {
          return "INFO";
        }
        break;
      case "Ending":
        if (cyranoMsg.com === "ACK") {
          console.log("ACK");
          toValue(this.matches)[""] = [
            defaultFencerStatus(),
            defaultFencerStatus(),
          ];
          toValue(this.status)[0] = {
            poultab: "",
            match: "",
            round: 1,
            time: "",
            stopwatch: undefined,
            type: "",
            weapon: "F",
            priority: "N",
            state: "W",
            doubles: 0,
            exchanges: 0,
          };
          this.cyranoState = "Waiting";
          return "NEXT";
        } else if (cyranoMsg.com === "NAK") {
          this.nak = true;
          this.nav.page = "nak";
          this.nav.menu = true;
          return "";
        }
        return "INFO";
      case "Skipping":
        toValue(this.matches)[""] = [
          defaultFencerStatus(),
          defaultFencerStatus(),
        ];
        toValue(this.status)[0] = {
          poultab: "",
          match: "",
          round: 1,
          time: "",
          stopwatch: undefined,
          type: "",
          weapon: "F",
          priority: "N",
          state: "W",
          doubles: 0,
          exchanges: 0,
        };
        this.cyranoState = "Waiting";
        return "NEXT";
    }
    return "";
  }
  unNak() {
    this.nak = false;
    this.nav.page = "tournament";
    this.reader?.releaseLock();
    this.reader = this.readab?.getReader();
  }
  async bout() {
    this.sendingData = true;
    console.log("sendTrue");
    await new Promise((res, rej) => this.writeRepeat(res, rej));
  }
  async writeRepeat(
    resolve: (value?: unknown) => void,
    reject: (reason?: any) => void,
  ) {
    if (this.check()) return resolve();
    else if (this.cyranoState === "Closed") return reject("Cyrano ended");
    try {
      if (
        toValue(this.status)[0].state === "H" ||
        toValue(this.status)[0].state === "W" ||
        toValue(this.status)[0].state === ""
      )
        await this.forceWrite();
    } catch (e) {}
    for (let i = 0; i < this.settings.cyranoOptions.interval; i++) {
      if (this.check()) return resolve();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    console.log(toValue(this.status)[0].state);
    await this.writeRepeat(resolve, reject);
  }
  async forceWrite() {
    this.reader?.releaseLock();
    this.writer?.releaseLock();
    this.writer = this.writeab?.getWriter();
    await this.write("INFO", "writeRepeat");
    this.reader = this.readab?.getReader();
  }
  check(): boolean {
    if (
      (toValue(this.status)[0].state === "E" ||
        this.cyranoState === "Skipping") &&
      !this.settings.cyranoOptions.replayMode
    ) {
      this.reader?.releaseLock();
      this.writer?.releaseLock();
      this.writer = this.writeab?.getWriter();
      this.reader = this.readab?.getReader();
      console.log("sendFalse");
      this.sendingData = false;
      return true;
    }
    return false;
  }
  set(cyr: CyranoMessage) {
    this.settings.settings.piste = cyr.piste;
    this.settings.settings.compe = cyr.compe;
    this.settings.settings.phase = cyr.phase === "" ? 0 : cyr.phase;
    toValue(this.status)[0] = cyr.status as CorrectStatus;
    switch (toValue(this.status)[0].poultab[0]) {
      case "P":
        this.settings.settings.rounds = toValue(this.status)[0].round;
        this.settings.settings.maxScore =
          this.settings.cyranoOptions.pointsPerMatch;
        break;
      default:
        this.settings.settings.rounds =
          this.settings.cyranoOptions.roundsPerTableMatch;
        this.settings.settings.maxScore =
          this.settings.cyranoOptions.pointsPerTableMatch;
    }
    this.settings.settings.allowTies = false;
  }
  async read(process: string = "read") {
    const { value, done } = (await this.reader?.read()) ?? {
      value: "",
      done: true,
    };
    this.cyranoLog(process, "done reading");
    if (done) {
      await new Promise((res) => this.stopCyrano(res));
      this.cyranoLog(process, "done");
      return true;
    }
    this.cyranoLog(process, "message got");

    const { data, remoteAddress, remotePort } = value;
    this.settings.cyranoOptions.remoteAddress = remoteAddress;
    const decoded = this.decoder.decode(data);
    this.cyranoLog(
      "process",
      process,
      ": received ",
      decoded,
      " from ",
      remoteAddress,
      ":",
      remotePort,
    );
    return new CyranoMessage(decoded);
  }
  async write(
    com: "NEXT" | "PREV" | "INFO" = "INFO",
    process: string = "write",
  ) {
    this.settings.cyranoOptions.ret = com;
    console.log(process, toValue(this.cyranoMatch));
    let message = toValue(this.cyranoMatch).toString(
      !this.settings.cyranoOptions.replayMode,
    );
    await this.writer?.ready;
    await this.writer?.write({
      data: this.encoder.encode(message),
      remoteAddress: this.settings.cyranoOptions.remoteAddress,
      remotePort: this.settings.cyranoOptions.port,
    });
    this.cyranoLog(
      process,
      "sent",
      message,
      "on port",
      this.settings.cyranoOptions.port,
      "to",
      this.settings.cyranoOptions.remoteAddress,
    );
  }
  cyranoLog(process: string, ...args: any) {
    console.log("process", process, ":", ...args);
    this.cyranoOut = args.join(" ");
  }
}
