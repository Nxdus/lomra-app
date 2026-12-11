"""Run the pinned video pipelines in a fresh process with local, verified weights."""

import importlib.util
import json
from pathlib import Path
from secrets import randbits
import sys

job_file, comfy_root, framepack_root = sys.argv[1:]
job = json.loads(Path(job_file).read_text(encoding="utf-8"))
sys.path.insert(0, comfy_root)
sys.argv[1:] = ["--novram" if job.get("assisted") else "--lowvram", "--preview-method", "none"]
if job.get("retrying"):
    sys.argv.append("--cpu-vae")

import av
import torch
import numpy as np
from PIL import Image, ImageOps
import comfy.options

comfy.options.enable_args_parsing()

import comfy.clip_vision
import comfy.sample
import comfy.samplers
import comfy.sd
import comfy.utils
from comfy_extras.nodes_lt import EmptyLTXVLatentVideo, LTXVConditioning, LTXVImgToVideo
from nodes import CLIPTextEncode, VAEDecodeTiled


def encode_text(paths, clip_type):
    clip = comfy.sd.load_clip(paths, clip_type=clip_type)
    encoder = CLIPTextEncode()
    positive = encoder.encode(clip, job["prompt"])[0]
    negative = encoder.encode(clip, "")[0]
    return positive, negative


def ltx_video(paths, pixels, seed):
    positive, negative = encode_text(paths[1:], comfy.sd.CLIPType.LTXV)
    model, _, vae, _ = comfy.sd.load_checkpoint_guess_config(paths[0], output_clip=False)
    if model is None or vae is None:
        raise RuntimeError("Could not read the LTX-Video checkpoint.")
    positive, negative = LTXVConditioning.execute(positive, negative, job["fps"]).result
    width, height, length = job["width"], job["height"], job["frames"]
    if pixels is None:
        latent, = EmptyLTXVLatentVideo.execute(width, height, length, 1).result
    else:
        positive, negative, latent = LTXVImgToVideo.execute(
            positive, negative, pixels, vae, width, height, length, 1, 1.0
        ).result
    # First pass of the 0.9.8 distilled schedule, without the optional spatial upscale.
    sigmas = torch.tensor([1.0, 0.9937, 0.9875, 0.9812, 0.9750, 0.9094, 0.7250, 0.4219, 0.0])
    samples = latent["samples"]
    noise = comfy.sample.prepare_noise(samples, seed)
    denoised = comfy.sample.sample_custom(
        model, noise, 1.0, comfy.samplers.sampler_object("euler"), sigmas, positive, negative, samples,
        noise_mask=latent.get("noise_mask"), callback=lambda step, *_: progress(step + 1, job["steps"]), seed=seed
    )
    return vae, {"samples": denoised}


def framepack_video(paths, pixels, seed):
    spec = importlib.util.spec_from_file_location("lomra_framepack", Path(framepack_root) / "__init__.py")
    wrapper = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = wrapper
    spec.loader.exec_module(wrapper)
    from lomra_framepack.nodes import FramePackSampler, LoadFramePackModel
    import folder_paths

    folder_paths.add_model_folder_path("diffusion_models", str(Path(paths[0]).parent))
    positive, negative = encode_text(paths[1:3], comfy.sd.CLIPType.HUNYUAN_VIDEO)
    vae = comfy.sd.VAE(sd=comfy.utils.load_torch_file(paths[3], safe_load=True))
    start = {"samples": vae.encode(pixels)}
    vision = comfy.clip_vision.load(paths[4]).encode_image(pixels, crop=False)
    model, = LoadFramePackModel().loadmodel(Path(paths[0]).name, "bf16", "fp8_e4m3fn", load_device="offload_device")
    sections = max(round(job["seconds"] * job["fps"] / 36), 1)
    calls = 0

    def sampling_progress(step, total, preview, **_):
        nonlocal calls
        if total == job["steps"]:
            calls += 1
            progress(calls, job["steps"] * sections)

    comfy.utils.set_progress_bar_global_hook(sampling_progress)
    latent, = FramePackSampler().process(
        model, shift=0.0, positive=positive, negative=negative, latent_window_size=9, use_teacache=True,
        total_second_length=job["seconds"], teacache_rel_l1_thresh=0.15, steps=job["steps"], cfg=1.0,
        guidance_scale=10.0, seed=seed, sampler="unipc_bh1", gpu_memory_preservation=4.0,
        start_latent=start, image_embeds=vision,
    )
    comfy.utils.set_progress_bar_global_hook(None)
    return vae, latent


def progress(step, total):
    print(f"LOMRA_STEP {step} {total}", flush=True)


def encode_video(frames):
    count = min(len(frames), round(job["seconds"] * job["fps"]))
    if count == 0:
        raise RuntimeError("The video model returned no frames.")
    with av.open(job["out"], mode="w", options={"movflags": "+faststart"}) as out:
        stream = out.add_stream("libx264", rate=job["fps"])
        stream.width = frames.shape[2]
        stream.height = frames.shape[1]
        stream.pix_fmt = "yuv420p"
        for pixels in frames[:count]:
            array = (pixels.clamp(0, 1) * 255).to(torch.uint8).cpu().numpy()
            for packet in stream.encode(av.VideoFrame.from_ndarray(array, format="rgb24")):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)


with torch.inference_mode():
    pixels = None
    if job["image"]:
        with Image.open(job["image"]) as source:
            image = ImageOps.fit(source.convert("RGB"), (job["width"], job["height"]), Image.Resampling.LANCZOS)
        pixels = torch.from_numpy(np.array(image)).float().unsqueeze(0) / 255
    pipeline = framepack_video if job["kind"] == "framepack" else ltx_video
    seed = job["seed"] if "seed" in job else randbits(63)
    vae, samples = pipeline(job["weights"], pixels, seed)
    tile_size, temporal_size = (128, 16) if job.get("retrying") else (256, 32)
    frames, = VAEDecodeTiled().decode(vae, samples, tile_size=tile_size, temporal_size=temporal_size)
    encode_video(frames)
