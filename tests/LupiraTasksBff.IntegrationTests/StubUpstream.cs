using System.Net.ServerSentEvents;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace LupiraTasksBff.IntegrationTests;

/// <summary>
/// In-process upstream the YARP cluster points at during tests: a real Kestrel listener on an ephemeral port
/// that echoes back what the proxy actually sent (path + auth headers), so tests assert observed behavior
/// rather than trusting the transform code. It also counts hits, so a test can prove a request never
/// reached the upstream at all.
/// </summary>
public sealed class StubUpstream : IAsyncDisposable
{
    private readonly WebApplication _app;
    private int _hits;

    public string Address { get; }

    public int Hits => Volatile.Read(ref _hits);

    /// <summary>Paths the stub answers 401 for, so a test can drive a rejected share token.</summary>
    public HashSet<string> Reject { get; } = [];

    public UpstreamEcho? LastStream { get; private set; }

    public SemaphoreSlim SecondFrame { get; } = new(0);

    private StubUpstream(WebApplication app, string address)
    {
        _app = app;
        Address = address;
    }

    public static async Task<StubUpstream> StartAsync()
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var app = builder.Build();

        StubUpstream? self = null;
        IResult Stream(HttpContext ctx)
        {
            Interlocked.Increment(ref self!._hits);
            self.LastStream = Echo(ctx);
            return TypedResults.ServerSentEvents(Frames(self, ctx.RequestAborted));
        }

        app.MapGet("/lists/{listId}/events", Stream);
        app.MapGet("/shared/{token}/events", Stream);
        app.Map("/{**path}", (HttpContext ctx) =>
        {
            Interlocked.Increment(ref self!._hits);
            if (self.Reject.Contains(ctx.Request.Path.ToString())) return Results.Unauthorized();
            return Results.Json(Echo(ctx));
        });

        await app.StartAsync();
        var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        self = new StubUpstream(app, address);
        return self;
    }

    public async ValueTask DisposeAsync() => await _app.DisposeAsync();

    private static UpstreamEcho Echo(HttpContext ctx) => new(
        ctx.Request.Path.ToString(),
        ctx.Request.Headers.Authorization.ToString(),
        ctx.Request.Headers["X-Dev-User"].ToString());

    private static async IAsyncEnumerable<SseItem<string>> Frames(StubUpstream self, [EnumeratorCancellation] CancellationToken ct)
    {
        yield return new SseItem<string>("""{"type":"heartbeat"}""", "heartbeat");
        await self.SecondFrame.WaitAsync(ct);
        yield return new SseItem<string>("""{"type":"changed","listId":"11111111-1111-1111-1111-111111111111"}""", "changed");
    }
}

public sealed record UpstreamEcho(string Path, string Authorization, string XDevUser);
